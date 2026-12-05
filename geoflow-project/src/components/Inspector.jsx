/**
 * The panel on the right. The Inspector tab shows the selected node's settings, result,
 * legend, details and download buttons. The Map tab shows every result on an interactive map.
 */
import { lazy, Suspense } from 'react';
import Icon from './Icon.jsx';
import ParamFields from './ParamFields.jsx';
import { CATEGORIES, NODE_TYPES } from '../nodes/registry.js';
import { BOUNDARY_COLOR, LAYER_COLORS } from '../config.js';
import { useWorkflow } from '../workflow/WorkflowContext.jsx';
import { downloadFile, exportJpeg, fileNameFromUrl, formatBounds, jpegOptions } from '../utils.js';
import { useUi } from '../uiContext.js';
import Legend, { formatValue } from './Legend.jsx';
import PanelStack, { usePanelLayout, WidthHandle } from './PanelStack.jsx';

// The map library is about 800 KB, so it's only loaded when a map is first opened.
export const MapPreview = lazy(() => import('./MapPreview.jsx'));

/** A link without its "?v=..." version part, so two versions of the same file count as the same. */
const stripVersion = (url) => url?.split('?')[0];

/**
 * Every result on the canvas that can go on the map, as a list of map layers: satellite photos,
 * outlines, map features, analysis results and other shapes.
 */
export function collectMapLayers(nodes) {
  const layers = [];
  const seen = new Set();
  let vectorIndex = 0;
  for (const node of nodes) {
    const r = node.data.result;
    if (!r) continue;
    const def = NODE_TYPES[node.type];
    if (r.satelliteBounds && r.outputImageUrl) {
      layers.push({
        id: `sat-${node.id}`,
        kind: 'imagery',
        // Tiles cut to the outline come from the backend. Otherwise the map uses ordinary Esri
        // tiles, limited to the photo's area.
        tiles: r.satelliteTilesUrl ?? null,
        url: r.outputImageUrl,
        bounds: r.satelliteBounds,
        color: '#94a3b8',
        label: `Satellite imagery${r.satelliteTilesUrl ? ' (clipped)' : ''} · ${r.location ?? node.id}`,
      });
    }
    // Shape results from analysis nodes are also passed on as outlines. Show each file only once,
    // and show analysis shapes as shapes rather than as outlines.
    if (r.boundaryGeoJsonUrl && !r.vectorGeoJsonUrl && !seen.has(stripVersion(r.boundaryGeoJsonUrl))) {
      seen.add(stripVersion(r.boundaryGeoJsonUrl));
      layers.push({ id: `bnd-${node.id}`, kind: 'boundary', url: r.boundaryGeoJsonUrl, bounds: r.boundaryBounds, color: BOUNDARY_COLOR, label: `${r.location ?? 'Boundary'} · ${def.summary(node.data)}` });
    }
    if (r.layerGeoJsonUrl) {
      layers.push({ id: `lyr-${node.id}`, kind: 'layer', layerType: r.layerType, url: r.layerGeoJsonUrl, color: LAYER_COLORS[r.layerType] ?? LAYER_COLORS.default, label: `${def.summary(node.data)} · ${r.location ?? ''}` });
    }
    if (r.rasterBounds && r.outputImageUrl && node.type !== 'OutputImageNode') {
      // Tiles drawn by the backend stay sharp when you zoom in. The preview picture is used if
      // there are no tiles.
      layers.push({ id: `ras-${node.id}`, kind: 'raster', url: r.rasterTilesUrl ?? r.outputImageUrl, tiles: r.rasterTilesUrl ?? null, bounds: r.rasterBounds, color: r.legend?.colors?.[4] ?? '#94a3b8', label: `${def.label} · ${def.summary(node.data)}` });
    }
    if (r.vectorGeoJsonUrl) {
      layers.push({ id: `vec-${node.id}`, kind: 'vector', url: r.vectorGeoJsonUrl, bounds: r.vectorBounds, color: LAYER_COLORS[r.layerType] ?? VECTOR_COLORS[vectorIndex++ % VECTOR_COLORS.length], label: `${def.label} · ${def.summary(node.data)}`, columns: r.columns ?? [], dateFormats: r.dateFormats });
    }
  }
  return layers;
}

// Colours for shape results on the map, used in turn
const VECTOR_COLORS = ['#ec4899', '#38bdf8', '#f59e0b', '#22c55e', '#a78bfa', '#ef4444'];

/** A raster result's lowest, highest, average and spread, and how much of it has data. */
function Stats({ stats }) {
  return (
    <div className="gf-stats">
      {[
        ['Min', stats.min],
        ['Max', stats.max],
        ['Mean', stats.mean],
        ['Std dev', stats.std],
      ].map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <strong className="gf-mono">{formatValue(value)}</strong>
        </div>
      ))}
      <div>
        <span>Valid</span>
        <strong className="gf-mono">{stats.validPercent}%</strong>
      </div>
    </div>
  );
}

function DetailRow({ label, children }) {
  return (
    <div className="gf-detail">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The Settings window: the selected node's title, description, settings and run buttons. */
function NodeSettings({ node }) {
  const { runNode, running } = useWorkflow();
  const { openOutput, openMap } = useUi();
  const def = NODE_TYPES[node.type];
  const category = CATEGORIES[def.category];
  return (
    <div className="gf-inspector__content" style={{ '--accent': category.color }}>
      <div className="gf-inspector__head">
        <span className="gf-node__icon gf-node__icon--lg">
          <Icon name={def.icon} size={16} />
        </span>
        <div>
          <div className="gf-inspector__title">{def.label}</div>
          <div className="gf-inspector__sub">{category.label}</div>
        </div>
      </div>
      <p className="gf-inspector__desc">{def.description}</p>
      {def.params.length > 0 && <ParamFields nodeId={node.id} def={def} data={node.data} />}
      <div className="gf-inspector__actions">
        <button type="button" className="gf-btn" disabled={running} onClick={() => runNode(node.id)}>
          <Icon name="play" size={16} /> Run node
        </button>
        <button type="button" className="gf-btn gf-btn--ghost" disabled={running} onClick={() => runNode(node.id, { force: true })}>
          <Icon name="refresh" size={16} /> Run again
        </button>
        {node.type === 'InteractiveMapNode' ? (
          <button type="button" className="gf-btn gf-btn--ghost" onClick={() => openMap(node.id)}>
            <Icon name="map" size={16} /> Open map
          </button>
        ) : (
          <button type="button" className="gf-btn gf-btn--ghost" onClick={() => openOutput(node.id)}>
            <Icon name="table" size={16} /> Output data
          </button>
        )}
      </div>
      {node.data.error && (
        <div className="gf-alert">
          <Icon name="alert" size={16} />
          <span>{node.data.error}</span>
        </div>
      )}
    </div>
  );
}

/** A window's note when there's nothing for it to show yet. */
const Waiting = ({ children }) => <p className="gf-hint gf-window__empty">{children}</p>;

/** The Output window: the result's picture, its downloads and legend. */
function NodeOutput({ node }) {
  const { log } = useWorkflow();
  const { showOnMap } = useUi();
  const def = NODE_TYPES[node.type];
  const r = node.data.result;
  const imageUrl = r?.outputImageUrl;
  if (!imageUrl) return <Waiting>{r ? 'This step makes no picture.' : 'Run this step to see its output.'}</Waiting>;
  return (
    <div className="gf-inspector__content">
      <a className="gf-inspector__image" href={imageUrl} target="_blank" rel="noreferrer">
        <img src={imageUrl} alt={`${def.label} output`} decoding="async" />
      </a>
      <div className="gf-inspector__actions">
        {node.type === 'ChartNode' ? (
          r.outputSvgUrl && (
            <button type="button" className="gf-btn gf-btn--small" onClick={() => downloadFile(r.outputSvgUrl)} title="The plot as an SVG: sharp at any size, editable in Illustrator or Inkscape">
              <Icon name="download" size={16} /> SVG
            </button>
          )
        ) : (
          <>
            <button
              type="button"
              className="gf-btn gf-btn--small"
              onClick={() => exportJpeg(jpegOptions(node, def)).catch((err) => log('error', err.message))}
              title="A finished map picture with a title, north arrow, scale bar and legend"
            >
              <Icon name="download" size={16} /> Download JPEG map
            </button>
            <button
              type="button"
              className="gf-btn gf-btn--small"
              onClick={() => exportJpeg(jpegOptions(node, def), 'svg').catch((err) => log('error', err.message))}
              title="The same finished map as an SVG: sharp at any size, editable in Illustrator or Inkscape"
            >
              <Icon name="download" size={16} /> Download SVG map
            </button>
          </>
        )}
        <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => downloadFile(imageUrl)} title="Just the picture, without the title or legend">
          <Icon name="download" size={16} /> {node.type === 'ChartNode' ? 'PNG' : 'Picture only'}
        </button>
        <a className="gf-btn gf-btn--ghost gf-btn--small" href={imageUrl} target="_blank" rel="noreferrer">
          <Icon name="external" size={16} /> Open
        </a>
        {(r.satelliteBounds || r.rasterBounds || r.vectorBounds || r.boundaryBounds) && (
          <button
            type="button"
            className="gf-btn gf-btn--ghost gf-btn--small"
            onClick={() => showOnMap(r.satelliteBounds || r.rasterBounds || r.vectorBounds || r.boundaryBounds)}
          >
            <Icon name="map" size={16} /> {r.satelliteBounds ? 'Explore imagery on map' : 'View on map'}
          </button>
        )}
      </div>
      {r.legend && <Legend legend={r.legend} />}
    </div>
  );
}

/** The Analysis window: statistics, the node's details and its data downloads. */
function NodeAnalysis({ node }) {
  const r = node.data.result;
  if (!(r && (r.stats || r.details || r.rasterUrl || r.vectorGeoJsonUrl))) {
    return <Waiting>{r ? 'This step has no figures to show.' : 'Run this step to see its figures.'}</Waiting>;
  }
  return (
    <div className="gf-inspector__content">
      {r.stats && <Stats stats={r.stats} />}
      {r.details && (
        <dl className="gf-details">
          {Object.entries(r.details).map(([label, value]) => (
            <DetailRow key={label} label={label}>
              {value}
            </DetailRow>
          ))}
        </dl>
      )}
      <div className="gf-inspector__actions">
        {r.rasterUrl && (
          <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => downloadFile(r.rasterUrl)}>
            <Icon name="download" size={16} /> GeoTIFF
          </button>
        )}
        {r.vectorGeoJsonUrl && (
          <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => downloadFile(r.vectorGeoJsonUrl)}>
            <Icon name="download" size={16} /> GeoJSON
          </button>
        )}
        {r.exportUrl && (
          <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => downloadFile(r.exportUrl)}>
            <Icon name="download" size={16} /> GeoPackage ({r.details?.To?.match(/EPSG:\d+/)?.[0] ?? 'new system'})
          </button>
        )}
        {r.tableUrl && (
          <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => downloadFile(r.tableUrl)}>
            <Icon name="download" size={16} /> CSV table
          </button>
        )}
      </div>
    </div>
  );
}

/** The Result window: where the result is, its files and the raw response. */
function NodeResult({ node }) {
  const r = node.data.result;
  if (!r) return <Waiting>Run this step to see its result.</Waiting>;
  return (
    <div className="gf-inspector__content">
      <dl className="gf-details">
        {r.location && <DetailRow label="Location">{r.location}</DetailRow>}
        {r.boundaryBounds && <DetailRow label="Extent">{formatBounds(r.boundaryBounds)}</DetailRow>}
        {r.satelliteBounds && <DetailRow label="Imagery extent">{formatBounds(r.satelliteBounds)}</DetailRow>}
        {r.layerType && <DetailRow label="Layer">{r.layerType}</DetailRow>}
        {node.data.elapsed != null && <DetailRow label="Run time">{node.data.elapsed.toFixed(1)}s</DetailRow>}
        {r.boundaryGeoJsonUrl && !r.vectorGeoJsonUrl && (
          <DetailRow label="Boundary">
            <button type="button" className="gf-link" onClick={() => downloadFile(r.boundaryGeoJsonUrl)}>
              {fileNameFromUrl(r.boundaryGeoJsonUrl)}
            </button>
          </DetailRow>
        )}
        {r.layerGeoJsonUrl && (
          <DetailRow label="GeoJSON">
            <button type="button" className="gf-link" onClick={() => downloadFile(r.layerGeoJsonUrl)}>
              {fileNameFromUrl(r.layerGeoJsonUrl)}
            </button>
          </DetailRow>
        )}
      </dl>
      <details className="gf-raw">
        <summary>Raw data</summary>
        <pre className="gf-mono">{JSON.stringify(r, null, 2)}</pre>
      </details>
    </div>
  );
}

/** Shown when no node is selected: keyboard shortcuts and a count of nodes. */
function EmptyState({ counts }) {
  return (
    <div className="gf-inspector__content gf-inspector__empty">
      <Icon name="sliders" size={24} />
      <h3>Nothing selected</h3>
      <p>Select a node to edit its settings and inspect its output.</p>
      <dl className="gf-details gf-shortcuts">
        <DetailRow label="Run workflow">
          <kbd>Ctrl</kbd> + <kbd>Enter</kbd>
        </DetailRow>
        <DetailRow label="Re-run everything">
          <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Enter</kbd>
        </DetailRow>
        <DetailRow label="Stop">
          <kbd>Esc</kbd>
        </DetailRow>
        <DetailRow label="Delete selection">
          <kbd>Del</kbd>
        </DetailRow>
      </dl>
      <p className="gf-hint">
        {counts.total} nodes · {counts.done} up to date. Unchanged nodes are cached and skipped on the next run.
      </p>
    </div>
  );
}

/** The Map window: every result, or the opened Interactive Map. */
function MapWindow({ theme, mapFocus, mapExpanded, onToggleMapExpanded, mapLayers, mapSettings, onShowAllResults }) {
  if (mapExpanded) {
    return (
      <div className="gf-inspector__content gf-inspector__empty">
        <Icon name="expand" size={24} />
        <h3>The map is on the canvas</h3>
        <p>It’s expanded over the node canvas. Your workflow is still there underneath.</p>
        <button type="button" className="gf-btn gf-btn--ghost" onClick={onToggleMapExpanded}>
          <Icon name="shrink" size={16} /> Move map back here
        </button>
      </div>
    );
  }
  return (
    <>
      {mapSettings && (
        <div className="gf-map__showing">
          <Icon name="map" size={16} />
          <span>
            Showing <strong>{mapSettings.title}</strong>
          </span>
          <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={onShowAllResults}>
            Show all results
          </button>
        </div>
      )}
      <Suspense fallback={<div className="gf-map gf-map--loading">Loading map…</div>}>
        <MapPreview layers={mapLayers} settings={mapSettings} theme={theme} focus={mapFocus} onToggleExpand={onToggleMapExpanded} />
      </Suspense>
    </>
  );
}

/**
 * The right hand panel: windows for the selected node's Settings, Output, Analysis and Result,
 * and the Map, which can be resized, collapsed and rearranged (see PanelStack.jsx). `reveal`
 * ({id, n}) opens one of them, for Show on map and Open map.
 */
export default function Inspector({ selectedNode, counts, reveal, onClose, ...map }) {
  const [layout, setLayout, resetLayout] = usePanelLayout();
  const node = selectedNode;
  const pick = (content) => (node ? content : <Waiting>Select a node to see this.</Waiting>);
  const windows = [
    { id: 'settings', title: node ? NODE_TYPES[node.type].label : 'Inspector', icon: 'sliders', content: node ? <NodeSettings node={node} /> : <EmptyState counts={counts} /> },
    { id: 'output', title: 'Output', icon: 'image', content: pick(node && <NodeOutput node={node} />) },
    { id: 'analysis', title: 'Analysis', icon: 'table', content: pick(node && <NodeAnalysis node={node} />) },
    { id: 'result', title: 'Result', icon: 'map', content: pick(node && <NodeResult node={node} />) },
    { id: 'map', title: 'Map', icon: 'map', flush: true, content: <MapWindow {...map} /> },
  ];
  return (
    <>
    {/* Outside the panel, so it can sit in the gap beside it */}
    <WidthHandle width={layout.width} onChange={(width) => setLayout((l) => ({ ...l, width }))} />
    <aside className="gf-inspector">
      <div className="gf-panel__bar">
        <span>Panel</span>
        <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={resetLayout} title="Put the windows back as they were at first">
          Reset layout
        </button>
        <button type="button" className="gf-icon-btn" onClick={onClose} title="Close panel" aria-label="Close panel">
          <Icon name="x" size={16} />
        </button>
      </div>
      <PanelStack windows={windows} layout={layout} setLayout={setLayout} reveal={reveal} />
    </aside>
    </>
  );
}
