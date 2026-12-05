/**
 * The interactive map in the Map tab (or expanded over the canvas). It shows every result as a
 * layer you can switch on and off, on top of a street map or satellite base map.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Map, { Layer, NavigationControl, Popup, ScaleControl, Source } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import Icon from './Icon.jsx';
import { BASEMAP_KEY, LEGEND_KEY } from '../config.js';
import { formatDate } from '../workflow/dataSteps.js';

// Two addresses for the same Esri service, so the map can fetch tiles from both at once.
const ESRI_IMAGERY = ['server', 'services'].map(
  (host) => `https://${host}.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`,
);
const ESRI_ATTRIBUTION = 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community';

// Street map styles from CARTO, a light one and a dark one to match the app's theme
const VECTOR_STYLES = {
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
};

const IMAGERY_STYLE = {
  version: 8,
  sources: {
    imagery: { type: 'raster', tiles: ESRI_IMAGERY, tileSize: 256, maxzoom: 19, attribution: ESRI_ATTRIBUTION },
  },
  layers: [{ id: 'imagery', type: 'raster', source: 'imagery' }],
};

const BASEMAPS = [
  ['map', 'Map'],
  ['satellite', 'Satellite'],
];

/** The base map style to use for the chosen base map and theme. */
function basemapStyle(basemap, theme) {
  if (basemap === 'satellite') return IMAGERY_STYLE;
  return VECTOR_STYLES[theme] ?? VECTOR_STYLES.light;
}

/** The base map chosen last time, or the street map. */
function savedBasemap() {
  try {
    const value = localStorage.getItem(BASEMAP_KEY);
    return BASEMAPS.some(([v]) => v === value) ? value : 'map';
  } catch {
    return 'map';
  }
}

// Drawing order, bottom to top: photos, analysis results, outlines, map features, other shapes
const KIND_ORDER = { imagery: 0, raster: 1, boundary: 2, layer: 3, vector: 4 };

// Filters that pick out areas, lines or points in a GeoJSON layer
const POLYGON = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
const LINE = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
const POINT = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];

/** The parts of a layer that show a tooltip when hovered. Photos and rasters don't. */
function hoverIds(layer) {
  if (layer.kind === 'imagery' || layer.kind === 'raster') return [];
  if (layer.kind === 'vector') return [`${layer.id}-fill`, `${layer.id}-line`, `${layer.id}-circle`];
  return [`${layer.id}-${layer.layerType === 'buildings' || layer.kind === 'boundary' ? 'fill' : 'line'}`];
}

/**
 * The box around a list of areas given as [south, north, west, east], in the
 * [[west, south], [east, north]] form the map's fitBounds expects.
 */
function toLngLatBounds(list) {
  const all = list.filter((b) => Array.isArray(b) && b.length === 4);
  if (!all.length) return null;
  const [s, n, w, e] = all.reduce(
    (acc, b) => [Math.min(acc[0], b[0]), Math.max(acc[1], b[1]), Math.min(acc[2], b[2]), Math.max(acc[3], b[3])],
    [90, -90, 180, -180],
  );
  return [
    [Math.max(w, -180), Math.max(s, -85)],
    [Math.min(e, 180), Math.min(n, 85)],
  ];
}

/**
 * A feature's values as [column, text] rows: the chosen columns in their order, or every
 * column with a value when none are chosen. At most `limit` rows.
 */
function featureRows(properties, columns, limit, dateFormats = {}) {
  const names = columns ?? Object.keys(properties);   // null means every column, [] none
  return names
    .filter((c) => properties[c] !== undefined && properties[c] !== null && properties[c] !== '')
    .slice(0, limit)
    .map((c) => {
      const v = properties[c];
      if (dateFormats[c]) return [c, formatDate(v, dateFormats[c])];
      return [c, typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 3 }) : String(v)];
    });
}

const NO_VALUE = '#a3a3a3';   // features without a value for the colour column

/**
 * A MapLibre colour expression for colouring features by a column: a smooth scale between the
 * column's lowest and highest value, or one colour per text value. Null if the column's
 * values aren't known yet (the map step hasn't run).
 */
function colourExpression({ column, stops, info }) {
  if (!info) return null;
  if (info.values) {
    const n = info.values.length;
    const pairs = info.values.flatMap((v, i) => [v, stops[Math.round((i * (stops.length - 1)) / Math.max(n - 1, 1))]]);
    return ['match', ['to-string', ['get', column]], ...pairs, NO_VALUE];
  }
  if (info.min === info.max) return ['case', ['has', column], stops[Math.floor(stops.length / 2)], NO_VALUE];
  const scale = stops.flatMap((c, i) => [info.min + ((info.max - info.min) * i) / (stops.length - 1), c]);
  return ['case', ['==', ['typeof', ['get', column]], 'number'], ['interpolate', ['linear'], ['get', column], ...scale], NO_VALUE];
}

const legendNumber = (v) => v.toLocaleString(undefined, { maximumFractionDigits: Math.abs(v) < 10 ? 3 : 1 });

/** One layer on the map, drawn to suit its kind (photo, raster, outline, features or other shapes). */
function MapLayer({ layer, visible, colour }) {
  const visibility = visible ? 'visible' : 'none';
  // Coloured by a column, or else the layer's own colour
  const paint = colour ?? layer.color;
  if (layer.kind === 'imagery') {
    // Live imagery you can zoom into, limited to the Satellite Photo node's area, instead of
    // the fixed picture the node made.
    const [s, n, w, e] = layer.bounds;
    return (
      <Source
        id={layer.id}
        type="raster"
        tiles={layer.tiles ? [layer.tiles] : ESRI_IMAGERY}
        tileSize={256}
        maxzoom={19}
        bounds={[w, s, e, n]}
        attribution={ESRI_ATTRIBUTION}
      >
        <Layer id={`${layer.id}-raster`} type="raster" layout={{ visibility }} />
      </Source>
    );
  }
  if (layer.kind === 'raster') {
    const [s, n, w, e] = layer.bounds;
    if (layer.tiles) {
      // Each tile is drawn from the GeoTIFF by the backend, so it stays sharp at every zoom level.
      return (
        <Source id={layer.id} type="raster" tiles={[layer.tiles]} tileSize={256} maxzoom={18} bounds={[w, s, e, n]}>
          <Layer id={`${layer.id}-raster`} type="raster" layout={{ visibility }} paint={{ 'raster-opacity': 0.85, 'raster-fade-duration': 0 }} />
        </Source>
      );
    }
    // Older results without tiles: the single preview picture, pinned at its four corners.
    return (
      <Source id={layer.id} type="image" url={layer.url} coordinates={[[w, n], [e, n], [e, s], [w, s]]}>
        <Layer id={`${layer.id}-raster`} type="raster" layout={{ visibility }} paint={{ 'raster-opacity': 0.85, 'raster-fade-duration': 0 }} />
      </Source>
    );
  }
  if (layer.kind === 'vector') {
    return (
      <Source id={layer.id} type="geojson" data={layer.url}>
        <Layer id={`${layer.id}-fill`} type="fill" filter={POLYGON} layout={{ visibility }} paint={{ 'fill-color': paint, 'fill-opacity': colour ? 0.7 : 0.25 }} />
        <Layer
          id={`${layer.id}-line`}
          type="line"
          filter={['any', POLYGON, LINE]}
          layout={{ visibility, 'line-join': 'round' }}
          // Coloured shapes get a thin white edge; coloured lines keep their colour
          paint={{ 'line-color': colour ? ['case', POLYGON, '#ffffff', colour] : paint, 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1, 12, 2] }}
        />
        <Layer
          id={`${layer.id}-circle`}
          type="circle"
          filter={POINT}
          layout={{ visibility }}
          paint={{ 'circle-color': paint, 'circle-radius': colour ? 6 : 4, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 }}
        />
      </Source>
    );
  }
  if (layer.kind === 'boundary') {
    return (
      <Source id={layer.id} type="geojson" data={layer.url}>
        <Layer id={`${layer.id}-fill`} type="fill" layout={{ visibility }} paint={{ 'fill-color': layer.color, 'fill-opacity': 0.08 }} />
        <Layer
          id={`${layer.id}-line`}
          type="line"
          layout={{ visibility, 'line-join': 'round' }}
          paint={{ 'line-color': layer.color, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 1, 10, 2.5] }}
        />
      </Source>
    );
  }
  if (layer.layerType === 'buildings') {
    return (
      <Source id={layer.id} type="geojson" data={layer.url}>
        <Layer id={`${layer.id}-fill`} type="fill" layout={{ visibility }} paint={{ 'fill-color': layer.color, 'fill-opacity': 0.75 }} />
      </Source>
    );
  }
  return (
    <Source id={layer.id} type="geojson" data={layer.url}>
      <Layer
        id={`${layer.id}-line`}
        type="line"
        layout={{ visibility, 'line-join': 'round', 'line-cap': 'round' }}
        paint={{
          'line-color': layer.color,
          'line-opacity': 0.9,
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 10, 1.5, 15, 3],
        }}
      />
    </Source>
  );
}

/**
 * The map. `layers` comes from collectMapLayers in Inspector.jsx. `focus` asks the map to zoom
 * to an area (from a node's Show on map button). Without it the map fits all the layers.
 */
export default function MapPreview({ layers, settings = null, theme = 'light', focus, expanded = false, onToggleExpand }) {
  const mapRef = useRef(null);
  const [hidden, setHidden] = useState({});
  // The Layers list folds down to its title, so it doesn't cover the map; remembered between visits
  const [legendOpen, setLegendOpen] = useState(() => {
    try {
      return localStorage.getItem(LEGEND_KEY) !== 'closed';
    } catch {
      return true;
    }
  });
  const toggleLegend = () =>
    setLegendOpen((open) => {
      try {
        localStorage.setItem(LEGEND_KEY, open ? 'closed' : 'open');
      } catch {
        /* private browsing: just not remembered */
      }
      return !open;
    });
  const [hover, setHover] = useState(null);
  const [popup, setPopup] = useState(null);
  const [basemap, setBasemap] = useState(() => settings?.basemap ?? savedBasemap());

  // An Interactive Map node sets its own base map
  useEffect(() => {
    if (settings?.basemap) setBasemap(settings.basemap);
  }, [settings?.basemap]);

  useEffect(() => {
    try {
      localStorage.setItem(BASEMAP_KEY, basemap);
    } catch {
      /* storage isn't available, so the choice just won't be remembered */
    }
  }, [basemap]);

  const ordered = useMemo(() => [...layers].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]), [layers]);
  // Rebuild the layers whenever the set changes, so the drawing order (photos at the bottom) stays right.
  const layersKey = ordered.map((l) => `${l.id}@${l.url}`).join('|');
  const bounds = useMemo(() => toLngLatBounds(ordered.map((l) => l.bounds)), [layersKey]);
  const focusBounds = useMemo(() => (focus ? toLngLatBounds([focus.bounds]) : null), [focus]);
  const interactiveIds = useMemo(
    () => ordered.flatMap(hoverIds),
    [layersKey],
  );

  const fitTo = useCallback((target, duration = 700) => {
    if (target && mapRef.current) mapRef.current.fitBounds(target, { padding: 36, duration, maxZoom: 15 });
  }, []);
  const fit = useCallback((duration) => fitTo(bounds, duration), [fitTo, bounds]);

  // Zooming to a requested area comes first. Otherwise fit everything.
  useEffect(() => {
    if (focusBounds) fitTo(focusBounds);
    else fit();
  }, [focusBounds, fit, fitTo]);

  const colourBy = settings?.colourBy;
  const colourExpr = useMemo(() => (colourBy ? colourExpression(colourBy) : null), [colourBy]);

  // The map layer a hovered or clicked feature belongs to, for its name
  const layerOf = useCallback((feature) => ordered.find((l) => feature.layer?.id?.startsWith(`${l.id}-`)), [ordered]);

  const onMouseMove = useCallback((e) => {
    const feature = e.features?.[0];
    if (!feature) return setHover(null);
    const p = feature.properties ?? {};
    if (settings) {
      // An Interactive Map shows the columns chosen for its tooltip (all of them if none are)
      const rows = featureRows(p, settings.tooltip, 8, layerOf(feature)?.dateFormats);
      // The tooltip is kept inside the map, however narrow the panel is
      const width = e.target.getContainer().clientWidth;
      const maxWidth = Math.min(260, width - 16);
      const left = Math.max(8, Math.min(e.point.x + 12, width - maxWidth - 8));
      return setHover(rows.length ? { x: left, y: e.point.y, maxWidth, title: layerOf(feature)?.label, rows } : null);
    }
    const name = p.shapeName || p.NAME_3 || p.NAME_2 || p.NAME_1 || p.COUNTRY || p.name || p.display_name;
    const measure =
      p.elevation != null ? `${p.elevation} m` : p.mean != null && p.mean !== 'NaN' ? `mean ${Number(p.mean).toFixed(3)}` : null;
    const kind = p.highway || p.railway || p.waterway || (p.building ? 'building' : null) || measure;
    if (!name && !kind) return setHover(null);
    setHover({ x: e.point.x, y: e.point.y, name, kind });
  }, [settings, layerOf]);

  // Clicking a feature opens a box with its values: the columns chosen for the popup, or all of them
  const onClick = useCallback(
    (e) => {
      const feature = e.features?.[0];
      if (!feature) return setPopup(null);
      setPopup({ lng: e.lngLat.lng, lat: e.lngLat.lat, title: layerOf(feature)?.label, rows: featureRows(feature.properties ?? {}, settings?.popup, 40, layerOf(feature)?.dateFormats) });
    },
    [settings, layerOf],
  );

  return (
    <div className="gf-map">
      {/* Rebuild the map when the base map changes. Changing the style in place would drop the layers on top of it. */}
      <Map
        key={`${basemap}-${theme}`}
        ref={mapRef}
        initialViewState={{ longitude: 0, latitude: 15, zoom: 1.3 }}
        mapStyle={basemapStyle(basemap, theme)}
        maxZoom={19}
        onLoad={() => fitTo(focusBounds ?? bounds, 0)}
        interactiveLayerIds={interactiveIds}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setHover(null)}
        onClick={onClick}
        attributionControl={{ compact: true }}
        style={{ width: '100%', height: '100%' }}
      >
        <NavigationControl position="top-right" showCompass={false} />
        <ScaleControl position="bottom-left" />
        <Fragment key={layersKey}>
          {ordered.map((layer) => (
            <MapLayer key={layer.id} layer={layer} visible={!hidden[layer.id]} colour={layer.columns?.includes(colourBy?.column) ? colourExpr : null} />
          ))}
        </Fragment>
        {popup && (
          <Popup longitude={popup.lng} latitude={popup.lat} onClose={() => setPopup(null)} closeOnClick={false} maxWidth="320px" className="gf-map__popup">
            {popup.title && <strong>{popup.title}</strong>}
            {popup.rows.length ? (
              <dl>
                {popup.rows.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>No values for the chosen columns.</p>
            )}
          </Popup>
        )}
      </Map>

      {settings?.title && <div className="gf-map__title">{settings.title}</div>}

      {onToggleExpand && (
        <button
          type="button"
          className="gf-map__expand"
          onClick={onToggleExpand}
          title={expanded ? 'Move the map back to the side panel' : 'Expand the map onto the canvas'}
          aria-label={expanded ? 'Move the map back to the side panel' : 'Expand the map onto the canvas'}
        >
          <Icon name={expanded ? 'shrink' : 'expand'} size={16} />
        </button>
      )}

      <div className="gf-map__basemap gf-segmented" role="radiogroup" aria-label="Base map">
        {BASEMAPS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={basemap === value}
            className={basemap === value ? 'is-active' : ''}
            onClick={() => setBasemap(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {hover && (
        <div
          className={`gf-map__tooltip ${hover.rows ? 'gf-map__tooltip--rows' : ''}`}
          style={hover.rows ? { left: hover.x, top: hover.y + 16, maxWidth: hover.maxWidth } : { left: hover.x + 12, top: hover.y + 12 }}
        >
          {hover.rows ? (
            <>
              {hover.title && <strong>{hover.title}</strong>}
              {hover.rows.map(([k, v]) => (
                <span key={k}>
                  {k}: <b>{v}</b>
                </span>
              ))}
            </>
          ) : (
            <>
              {hover.name && <strong>{hover.name}</strong>}
              {hover.kind && <span>{hover.kind}</span>}
            </>
          )}
        </div>
      )}

      <div className={`gf-map__legend ${legendOpen ? '' : 'is-closed'}`}>
        <div className="gf-map__legend-head">
          <button type="button" className="gf-map__legend-toggle" onClick={toggleLegend} aria-expanded={legendOpen} title={legendOpen ? 'Hide the layers list' : 'Show the layers list'}>
            <Icon name="chevron" size={14} className="gf-map__legend-chevron" />
            Layers{ordered.length ? ` (${ordered.length})` : ''}
          </button>
          <button type="button" className="gf-icon-btn gf-icon-btn--small" onClick={() => fit()} disabled={!bounds} title="Zoom to data" aria-label="Zoom to data">
            <Icon name="fit" size={16} />
          </button>
        </div>
        {legendOpen && ordered.length === 0 && <p className="gf-hint">Run an Outline, Satellite Photo or Map Features node to see it here.</p>}
        {legendOpen && ordered.length > 1 && (
          <label className="gf-map__legend-item gf-map__legend-all">
            <input
              type="checkbox"
              checked={ordered.every((l) => !hidden[l.id])}
              ref={(el) => el && (el.indeterminate = ordered.some((l) => hidden[l.id]) && ordered.some((l) => !hidden[l.id]))}
              onChange={(e) => setHidden(e.target.checked ? {} : Object.fromEntries(ordered.map((l) => [l.id, true])))}
            />
            <span className="gf-map__legend-label">All layers</span>
          </label>
        )}
        {legendOpen && [...ordered].reverse().map((layer) => (
          <label key={layer.id} className="gf-map__legend-item">
            <input
              type="checkbox"
              checked={!hidden[layer.id]}
              onChange={() => setHidden((h) => ({ ...h, [layer.id]: !h[layer.id] }))}
            />
            <span className={`gf-swatch gf-swatch--${layer.kind}`} style={{ '--swatch': layer.color }} />
            <span className="gf-map__legend-label">{layer.label}</span>
          </label>
        ))}
        {legendOpen && colourBy && colourExpr && (
          <div className="gf-map__colour">
            <span className="gf-map__colour-title">Coloured by {colourBy.column}</span>
            {colourBy.info.values ? (
              colourBy.info.values.map((v, i) => (
                <span key={v} className="gf-map__colour-item">
                  <i style={{ background: colourExpr[3 + i * 2] }} />
                  {v}
                </span>
              ))
            ) : (
              <>
                <i className="gf-map__colour-bar" style={{ background: `linear-gradient(to right, ${colourBy.stops.join(', ')})` }} />
                <span className="gf-map__colour-scale gf-mono">
                  <span>{legendNumber(colourBy.info.min)}</span>
                  <span>{legendNumber(colourBy.info.max)}</span>
                </span>
              </>
            )}
          </div>
        )}
        {legendOpen && colourBy && !colourExpr && <p className="gf-hint">Run the Interactive Map step to colour by {colourBy.column}.</p>}
      </div>
    </div>
  );
}
