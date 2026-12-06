/**
 * The analysis node types. They work like the ones in registry.js; the code that runs them is
 * in geoflow-backend/spatial/nodes.py.
 *
 * `inputs` gives a node several named inputs (like "Raster" and "Mask"). When the workflow
 * runs, each connected result is sent with an `_input` value naming the input it's plugged
 * into, so the backend can tell them apart.
 */

import { compassDirection } from '../components/AngleDials.jsx';
import { parseSteps, stepWords } from '../workflow/dataSteps.js';

/** The Plot node's kinds, and what a bar can show. */
const PLOT_KINDS = [['map', 'Map (gdf.plot)'], ['scatter', 'Scatter'], ['histogram', 'Histogram'], ['bar', 'Bar'], ['line', 'Line'], ['box', 'Box'], ['heatmap', 'Correlation heatmap']];
const noStyle = (d) => !d.styleOpen;
const mapAxes = (d) => d.mapAxes ?? 'none';
const noAxes = (d) => noStyle(d) || (d.chartType === 'map' && mapAxes(d) === 'none');   // a map has axes only when asked
// On a map with only one axis shown, the other axis's title and range go too
const noX = (d) => noAxes(d) || (d.chartType === 'map' && mapAxes(d) === 'y');
const noY = (d) => noAxes(d) || (d.chartType === 'map' && mapAxes(d) === 'x');
const JOIN_PREDICATES = [['intersects', 'Touch or overlap the Right shapes'], ['within', 'Sit within the Right shapes'], ['contains', 'Contain the Right shapes'], ['touches', 'Share an edge with the Right shapes'], ['nearest', 'Are nearest to the Right shapes']];
const JOIN_SUMMARIES = [['none', 'No, one row per match'], ['count', 'Count the matches'], ['mean', 'Average of a column'], ['sum', 'Total of a column'], ['min', 'Smallest of a column'], ['max', 'Largest of a column']];
const PLOT_STATS = [['mean', 'Average'], ['median', 'Median'], ['sum', 'Total'], ['count', 'Number of rows'], ['min', 'Smallest'], ['max', 'Largest']];

// Filter's comparisons. The values match OPERATORS in geoflow-backend/spatial/filters.py.
export const FILTER_OPERATORS = [
  ['>', '>'],
  ['>=', '≥'],
  ['<', '<'],
  ['<=', '≤'],
  ['=', '='],
  ['!=', '≠'],
  ['contains', 'contains'],
  ['empty', 'is empty'],
  ['notempty', 'is not empty'],
];

/** Filter's conditions, stored as JSON: [{column, op, value}]. Empty (or unreadable) means none. */
export function filterConditions(value) {
  try {
    const list = value ? JSON.parse(value) : [];
    return Array.isArray(list) ? list.filter((c) => c && typeof c === 'object') : [];
  } catch {
    return [];
  }
}

/** One condition in words, like "price > 500000". */
export function conditionText(c) {
  const op = FILTER_OPERATORS.find(([v]) => v === c.op)?.[1] ?? c.op;
  return ['empty', 'notempty'].includes(c.op) ? `${c.column} ${op}` : `${c.column} ${op} ${c.value ?? ''}`;
}

/** A Dataset's kept columns, stored as a JSON list. Empty (or unreadable) means every column. */
/** A column picker's choice: null for every column (an empty value), or the list, [] when none are ticked. */
export function chosenColumns(value) {
  return value === '[]' ? [] : keptColumns(value).length ? keptColumns(value) : null;
}

export function keptColumns(value) {
  try {
    const list = value ? JSON.parse(value) : [];
    return Array.isArray(list) ? list.filter((c) => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

/** Today's date minus `daysAgo` days, as YYYY-MM-DD. */
const isoDate = (daysAgo = 0) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

const COLLECTIONS = [
  ['sentinel-2-l2a', 'Satellite photo · sharp (Sentinel-2, 10 m)'],
  ['landsat-c2-l2', 'Satellite photo · wider history (Landsat, 30 m)'],
  ['cop-dem-glo-30', 'Surface height (DSM, 30 m, includes buildings and trees)'],
  ['3dep-seamless', 'Ground height, bare earth (DTM, 10 m, United States only)'],
  ['jrc-gsw', 'Past flooding and water, 1984 to 2021 (JRC, 30 m)'],
];
// Heights and water history don't change over time, so they have no dates or cloud limit.
const isDem = (d) => ['cop-dem-glo-30', '3dep-seamless', 'jrc-gsw'].includes(d.collection);

// What the data node can give you from a satellite photo. The values match SATELLITE_MEASURES in
// geoflow-backend/spatial/nodes.py.
const MEASURES = [
  ['bands', 'The photo itself (all colour bands)'],
  ['temperature', 'Surface temperature, °C (Landsat only)'],
  ['ndvi', 'Vegetation: how green / plant health (NDVI)'],
  ['savi', 'Vegetation on dry, sparse land (SAVI)'],
  ['evi', 'Vegetation in dense forest (EVI)'],
  ['ndwi', 'Open water (NDWI)'],
  ['mndwi', 'Water in towns (MNDWI)'],
  ['ndbi', 'Built-up areas (NDBI)'],
  ['nbr', 'Burned areas (NBR)'],
];

const INDICES = [
  ['ndvi', 'How green / plant health (NDVI)'],
  ['savi', 'Plant health on dry, sparse land (SAVI)'],
  ['evi', 'Plant health in dense forest (EVI)'],
  ['ndwi', 'Open water (NDWI)'],
  ['mndwi', 'Water in towns (MNDWI)'],
  ['ndbi', 'Built-up areas (NDBI)'],
  ['nbr', 'Burned areas (NBR)'],
];

// Where Change Coordinate System can convert to. The values match CRS_TARGETS in
// geoflow-backend/spatial/nodes.py.
const CRS_TARGETS = [
  ['utm', 'UTM zone of the data (metres, best for analysis)'],
  ['EPSG:4326', 'Latitude and longitude (WGS 84)'],
  ['EPSG:3857', 'Web Mercator (web maps)'],
  ['custom', 'Another system, by EPSG code'],
];

// What Cut with Outline does with shapes that cross the outline
const CROSSING = [
  ['cut', 'Cut them at the outline'],
  ['whole', 'Keep them whole'],
  ['drop', 'Leave them out'],
];

const STATS = [
  ['mean', 'Average'],
  ['min', 'Lowest'],
  ['max', 'Highest'],
  ['std', 'How much it varies'],
  ['sum', 'Total'],
  ['count', 'Number of pixels'],
];

/** The label for a value in a list of [value, label] options. */
const label = (options, value) => options.find(([v]) => v === value)?.[1] ?? value;

export const SPATIAL_NODE_TYPES = {
  // Getting data

  StacNode: {
    produces: ['raster'],
    accepts: ['area'],
    label: 'Satellite and Elevation Data',
    category: 'source',
    icon: 'cloudDown',
    description:
      'Recent satellite photos (a cloud free mix of the clearest days), measurements from them such as NDVI or surface temperature, or surface or ground height for your area, from Microsoft Planetary Computer. GIS term: STAC search.',
    // Written as a getter so each new node gets the last 3 months up to today, not up to the
    // day the app was loaded.
    get defaults() {
      return { collection: 'sentinel-2-l2a', measure: 'bands', startDate: isoDate(90), endDate: isoDate(0), maxCloud: 20 };
    },
    params: [
      {
        key: 'collection',
        label: 'What to get',
        type: 'select',
        options: COLLECTIONS,
        hint: 'Photos combine the clearest days in the date range. Large areas and long date ranges take a few minutes.',
      },
      {
        key: 'measure',
        label: 'What to measure',
        type: 'select',
        options: MEASURES,
        hidden: isDem,
        hint: 'Keep "The photo itself" if you want to connect other analysis nodes to all the bands. Surface temperature is of the ground, not the air, and only Landsat can measure it.',
      },
      // From can't be later than To, nor To earlier than From
      { key: 'startDate', label: 'From', type: 'date', notAfter: 'endDate', hidden: isDem },
      { key: 'endDate', label: 'To', type: 'date', notBefore: 'startDate', hidden: isDem },
      { key: 'maxCloud', label: 'Skip photos cloudier than', type: 'slider', min: 0, max: 100, step: 5, suffix: '%', hidden: isDem },
    ],
    summary: (d) =>
      d.collection === 'jrc-gsw'
        ? 'Water history 1984 to 2021'
        : isDem(d)
          ? d.collection === '3dep-seamless' ? 'Ground height, bare earth (DTM, 10 m)' : 'Surface height (DSM, 30 m)'
          : `${d.measure && d.measure !== 'bands' ? label(MEASURES, d.measure).split(' (')[0] : label(COLLECTIONS, d.collection).split(' ·')[0]} · ${d.startDate} to ${d.endDate}`,
  },
  ChartNode: {
    accepts: ['table', 'vector', 'raster'],
    label: 'Plot',
    category: 'output',
    icon: 'table',
    hasOutput: false,
    // Resizable like Image Output, so the plot can be made as big as needed on the canvas
    resizable: { width: 360, height: 360, minWidth: 220, minHeight: 200 },
    settingsInPanel: true,
    description:
      'Plots data the way you would in a notebook: a map of shapes coloured by a column (gdf.plot), or a scatter, histogram, bar, line, box or correlation heatmap (seaborn). Connect a table (a Dataset), vector data or rasters. For a map, connect several shape layers: the ones without the Colour by column are drawn underneath in light grey, like countries under cities; a raster is a grid of numbers, so each band is a column and each cell a row. The matching Python shows under the plot. Download it as a PNG or an SVG. Drag its corners to resize.',
    defaults: {
      chartType: 'scatter', xColumn: '', yColumn: '', hueColumn: '', stat: 'mean', bins: 20, colormap: 'viridis', chartTitle: '', mapAxes: 'none', mapUnits: 'degrees',
      styleOpen: false, gridLines: 'auto', gridStyle: 'solid', frame: 'open', plotColour: '', markerSize: 0, lineWidth: 2,
      xLabel: '', yLabel: '', xRange: '', yRange: '', logX: false, logY: false, legendPosition: 'best', fontSize: 'normal',
      plotSize: 'auto', plotDpi: 150, transparent: false,
    },
    params: [
      { key: 'chartType', label: 'Plot', type: 'select', options: PLOT_KINDS },
      {
        key: 'xColumn',
        label: (d) => ({ histogram: 'Values', box: 'Values', bar: 'Groups' })[d.chartType] ?? 'X axis',
        type: 'column',
        noneLabel: 'Choose a column',
        hidden: (d) => d.chartType === 'map' || d.chartType === 'heatmap',
      },
      {
        key: 'yColumn',
        label: (d) => (d.chartType === 'bar' ? 'Value' : 'Y axis'),
        type: 'column',
        noneLabel: 'Choose a column',
        hidden: (d) => !['scatter', 'line', 'bar'].includes(d.chartType) || (d.chartType === 'bar' && d.stat === 'count'),
      },
      { key: 'stat', label: 'Each bar shows', type: 'select', options: PLOT_STATS, hidden: (d) => d.chartType !== 'bar' },
      {
        key: 'hueColumn',
        label: (d) => (d.chartType === 'box' ? 'Split by' : 'Colour by'),
        type: 'column',
        noneLabel: (d) => (d.chartType === 'box' ? 'None, one box' : 'None, one colour'),
        hidden: (d) => !['map', 'scatter', 'box'].includes(d.chartType),
        hint: 'Numbers get a colour scale; text gets one colour per value.',
      },
      { key: 'colormap', label: 'Colour map', type: 'colormap', hidden: (d) => !['map', 'scatter'].includes(d.chartType) || !d.hueColumn },
      { key: 'mapAxes', label: 'Axes', type: 'segmented', options: [['none', 'None'], ['x', 'X'], ['y', 'Y'], ['both', 'Both']], hidden: (d) => d.chartType !== 'map' },
      {
        key: 'mapUnits',
        label: 'Axes show',
        type: 'select',
        options: [['degrees', 'Longitude and latitude (degrees)'], ['metres', 'Eastings and northings (metres, local UTM zone)'], ['own', "The file's own coordinate system"]],
        hidden: (d) => d.chartType !== 'map' || mapAxes(d) === 'none',
      },
      { key: 'bins', label: 'Number of bars', type: 'number', min: 2, max: 200, step: 1, hidden: (d) => d.chartType !== 'histogram' },
      { key: 'chartTitle', label: 'Title', type: 'text', placeholder: 'Optional, made from the columns if empty' },
      { key: 'styleOpen', label: 'Show style settings', type: 'toggle', hint: 'Grid lines, frame, colours, axis titles and ranges, legend, text size and picture size.' },
      { key: 'gridLines', label: 'Grid lines', type: 'select', options: [['auto', 'As suits the plot'], ['both', 'Both ways'], ['horizontal', 'Across only'], ['vertical', 'Up and down only'], ['none', 'None']], hidden: noAxes },
      { key: 'gridStyle', label: 'Grid line style', type: 'segmented', options: [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']], hidden: (d) => noAxes(d) || d.gridLines === 'none' },
      { key: 'frame', label: 'Frame', type: 'segmented', options: [['open', 'Left and bottom'], ['box', 'Box'], ['none', 'None']], hidden: noAxes },
      { key: 'plotColour', label: 'Colour', type: 'color', placeholder: '#3a81f6', hint: 'For plots in one colour. Coloured by a column, the colour map is used instead.', hidden: (d) => noStyle(d) || d.chartType === 'heatmap' },
      { key: 'markerSize', label: 'Dot size', type: 'number', min: 0, max: 200, step: 1, hint: '0 picks a size to suit the number of dots.', hidden: (d) => noStyle(d) || d.chartType !== 'scatter' },
      { key: 'lineWidth', label: 'Line width', type: 'number', min: 0.5, max: 10, step: 0.5, hidden: (d) => noStyle(d) || d.chartType !== 'line' },
      { key: 'xLabel', label: 'X axis title', type: 'text', placeholder: 'Optional, the column name if empty', hidden: noX },
      { key: 'yLabel', label: 'Y axis title', type: 'text', placeholder: 'Optional, the column name if empty', hidden: noY },
      { key: 'xRange', label: 'X axis range', type: 'text', placeholder: 'For example 0, 100', hint: 'Lowest and highest, with a comma between. Leave a side empty to keep it, like , 100.', hidden: (d) => noX(d) || ['bar', 'box', 'heatmap'].includes(d.chartType) },
      { key: 'yRange', label: 'Y axis range', type: 'text', placeholder: 'For example 0, 100', hidden: (d) => noY(d) || d.chartType === 'heatmap' },
      { key: 'logX', label: 'Log scale on the X axis', type: 'toggle', hidden: (d) => noStyle(d) || ['map', 'bar', 'box', 'heatmap'].includes(d.chartType) },
      { key: 'logY', label: 'Log scale on the Y axis', type: 'toggle', hidden: (d) => noStyle(d) || ['map', 'heatmap'].includes(d.chartType) },
      { key: 'legendPosition', label: 'Legend', type: 'select', options: [['best', 'Where it fits best'], ['upper right', 'Top right'], ['upper left', 'Top left'], ['lower right', 'Bottom right'], ['lower left', 'Bottom left'], ['outside', 'Outside, on the right'], ['none', 'Hidden']], hint: 'For plots coloured by a text column. A colour scale always sits on the right.', hidden: (d) => noStyle(d) || !['map', 'scatter'].includes(d.chartType) },
      { key: 'fontSize', label: 'Text size', type: 'segmented', options: [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large'], ['larger', 'Larger']], hidden: noStyle },
      { key: 'plotSize', label: 'Shape', type: 'segmented', options: [['auto', 'Auto'], ['wide', 'Wide'], ['square', 'Square'], ['tall', 'Tall'], ['large', 'Large']], hidden: noStyle },
      { key: 'plotDpi', label: 'Picture quality', type: 'segmented', options: [[100, 'Screen'], [150, 'Good'], [300, 'Print']], hidden: noStyle },
      { key: 'transparent', label: 'See-through background', type: 'toggle', hidden: noStyle },
    ],
    summary: (d) =>
      ({
        map: d.hueColumn ? `Map coloured by ${d.hueColumn}` : 'Map of the shapes',
        histogram: `Histogram of ${d.xColumn || '?'}`,
        bar: d.stat === 'count' ? `Count per ${d.xColumn || '?'}` : `${d.stat} ${d.yColumn || '?'} per ${d.xColumn || '?'}`,
        box: `Box plot of ${d.xColumn || '?'}${d.hueColumn ? ` per ${d.hueColumn}` : ''}`,
        heatmap: 'Correlation heatmap',
      })[d.chartType] ?? `${d.yColumn || '?'} against ${d.xColumn || '?'}`,
  },
  VariableNode: {
    accepts: ['table', 'vector'],
    produces: ['table', 'vector'],
    label: 'Dataset',
    category: 'input',
    icon: 'table',
    description:
      'Holds a dataset under a name, like df = pd.read_csv(...) in Python. Connect a table or vector data (from Upload File, Map Features or another step), keep the columns and rows you want, and choose what it becomes: a DataFrame (a table) or a GeoDataFrame (shapes on the map). Only the kept columns and rows are read.',
    defaults: { varName: 'df', becomes: 'dataframe', keepColumns: '', rowLimit: 0, lonColumn: '', latColumn: '' },
    params: [
      { key: 'varName', label: 'Name', type: 'text', placeholder: 'For example houses', mono: true },
      {
        key: 'becomes',
        label: 'Becomes',
        type: 'segmented',
        options: [['dataframe', 'DataFrame'], ['geodataframe', 'GeoDataFrame']],
        hint: 'DataFrame is a table. GeoDataFrame puts the rows on the map, from the shapes in the file or from longitude and latitude columns.',
      },
      { key: 'keepColumns', label: 'Columns to keep', type: 'columns' },
      {
        key: 'rowLimit',
        label: 'Rows to keep',
        type: 'number',
        min: 0,
        step: 1,
        hint: '0 keeps every row. Otherwise the first rows, like df.head(N).',
      },
      {
        key: 'lonColumn',
        label: 'Longitude column',
        type: 'text',
        placeholder: 'Found by name if empty',
        hidden: (d) => d.becomes !== 'geodataframe',
        hint: 'For tables only. Left empty, a column named longitude, lon, lng or x is used.',
      },
      {
        key: 'latColumn',
        label: 'Latitude column',
        type: 'text',
        placeholder: 'Found by name if empty',
        hidden: (d) => d.becomes !== 'geodataframe',
        hint: 'Left empty, a column named latitude, lat or y is used.',
      },
    ],
    summary: (d) => {
      const kept = chosenColumns(d.keepColumns)?.length;
      return `${d.varName || 'df'} = ${d.becomes === 'geodataframe' ? 'GeoDataFrame' : 'DataFrame'}${kept === 0 ? ' · no columns' : kept ? ` · ${kept} columns` : ''}${d.rowLimit ? ` · first ${d.rowLimit} rows` : ''}`;
    },
  },
  LocalFileNode: {
    produces: ['raster', 'vector', 'table'],
    label: 'Upload File',
    category: 'source',
    icon: 'upload',
    hasInput: false,
    description:
      'Use a file you already have: a map file (GeoTIFF, GeoJSON, GeoPackage, KML or shapefile, picking all its parts or a .zip) or a table (CSV or Excel). Connect a table to a Dataset to pick its columns and rows.',
    defaults: {},
    params: [
      {
        key: 'localFiles',
        label: 'File',
        type: 'file',
        accept: '.tif,.tiff,.geojson,.json,.gpkg,.kml,.fgb,.zip,.shp,.shx,.dbf,.prj,.cpg,.csv,.tsv,.xlsx,.xls',
      },
    ],
    summary: (d) => d.localFiles?.root || (d.serverFile ? `${d.serverFile} (kept on the server)` : 'No file chosen'),
  },
  WebDataNode: {
    produces: ['raster', 'vector', 'table'],
    label: 'Web Data',
    category: 'source',
    icon: 'cloudDown',
    hasInput: false,
    description:
      "Data from a link, like gpd.read_file(url) or pd.read_csv(url) in Python: a GeoJSON, CSV, Excel, GeoTIFF, GeoPackage, KML or zipped shapefile on a website, or a query link from a map service that gives GeoJSON or CSV (ArcGIS, OGC API Features, open data portals). It's downloaded once and kept, so later runs are quick; Download again fetches it afresh. For roads, rivers and buildings from OpenStreetMap, use Map Features.",
    defaults: { url: '', refreshKey: '' },
    params: [
      {
        key: 'url',
        label: 'Link',
        type: 'text',
        mono: true,
        placeholder: 'https://example.org/data.geojson',
        hint: 'Links to this computer or a private network are refused. Up to 200 MB.',
      },
      { key: 'refreshKey', label: 'Kept copy', type: 'refresh', hint: 'Fetch the file again, for data that has changed on the website.' },
    ],
    summary: (d) => {
      try {
        const u = new URL(d.url);
        return `${u.hostname} · ${decodeURIComponent(u.pathname.split('/').pop() || '')}`;
      } catch {
        return 'No link yet';
      }
    },
  },

  // Terrain

  SlopeNode: {
    produces: ['raster'],
    accepts: ['raster'],
    label: 'Steepness (Slope)',
    category: 'terrain',
    icon: 'mountain',
    description: 'How steep the ground is everywhere, from elevation data (Surface or Ground height). Useful for landslide or erosion risk. GIS term: slope (Horn method).',
    defaults: { units: 'degrees', zFactor: 1 },
    params: [
      { key: 'units', label: 'Units', type: 'segmented', options: [['degrees', 'Degrees'], ['percent', 'Percent']] },
      { key: 'zFactor', label: 'Height exaggeration', type: 'number', min: 1, step: 1, hint: 'Leave at 1 for normal results.' },
    ],
    summary: (d) => `Steepness in ${d.units}`,
  },
  AspectNode: {
    produces: ['raster'],
    accepts: ['raster'],
    label: 'Slope Direction (Aspect)',
    category: 'terrain',
    icon: 'compass',
    description: 'Which compass direction each slope faces (north, east, south or west), for things like sunlight or farming. GIS term: aspect.',
    defaults: {},
    params: [],
    summary: () => 'Facing direction',
  },
  RuggednessNode: {
    produces: ['raster'],
    accepts: ['raster'],
    label: 'Ruggedness',
    category: 'terrain',
    icon: 'activity',
    description: 'How bumpy or rough the ground is. GIS term: Terrain Ruggedness Index (TRI).',
    defaults: {},
    params: [],
    summary: () => 'How rough the ground is',
  },
  HillshadeNode: {
    produces: ['raster'],
    accepts: ['raster'],
    label: 'Hillshade',
    category: 'terrain',
    icon: 'hillshade',
    description: 'Shows hills and valleys as if lit by the sun, from elevation data (Surface or Ground height). Also called shaded relief.',
    defaults: { azimuth: 315, altitude: 45, zFactor: 1 },
    params: [
      { key: 'azimuth', label: 'Sun direction', type: 'compass', step: 5 },
      { key: 'altitude', label: 'Sun height', type: 'elevation', min: 1, max: 90, step: 1 },
      { key: 'zFactor', label: 'Vertical exaggeration', type: 'number', min: 1, step: 1 },
    ],
    summary: (d) => `Sun from the ${compassDirection(d.azimuth)}, ${d.altitude}° high`,
  },
  ContourNode: {
    produces: ['vector'],
    accepts: ['raster'],
    label: 'Contour Lines',
    category: 'terrain',
    icon: 'waves',
    description: 'Lines joining places of equal height, like on a hiking map.',
    defaults: { interval: 20 },
    params: [{ key: 'interval', label: 'Height between lines (m)', type: 'number', min: 0.1, step: 5 }],
    summary: (d) => `Every ${d.interval} m`,
  },

  HandNode: {
    produces: ['raster'],
    label: 'Height Above River (HAND)',
    category: 'terrain',
    icon: 'droplet',
    description:
      'How many metres each place sits above the river it drains into. Places only a few metres above their river flood first, so this is the main terrain input for flood mapping. It works out rivers from Ground height data and adds any rivers you connect to Rivers, which matters for flat land and for big rivers that start outside your area. GIS term: HAND, with stream burning.',
    inputs: [
      { id: 'dem', label: 'Ground height', accepts: ['raster'] },
      { id: 'rivers', label: 'Rivers (optional)', accepts: ['vector'], optional: true },
    ],
    defaults: { minArea: 1, terrainStreams: 'auto' },
    params: [
      {
        key: 'minArea',
        label: 'Smallest river (km² draining into it)',
        type: 'number',
        min: 0.1,
        step: 0.5,
        hint: 'About 1 includes small streams. 10 to 50 keeps only larger rivers.',
      },
      {
        key: 'terrainStreams',
        label: 'Work out streams from the terrain',
        type: 'segmented',
        options: [['auto', 'Auto'], ['yes', 'Yes'], ['no', 'No']],
        hint: 'Auto: when Rivers are connected and the land is flat (under 40 m from low to high), only the connected rivers are used, because streams traced on flat ground are unreliable.',
      },
    ],
    summary: (d) => `Rivers from ${d.minArea} km²`,
  },

  // Analysing images (rasters)

  WeightedOverlayNode: {
    produces: ['raster'],
    label: 'Combine Factors',
    category: 'raster',
    icon: 'scale',
    description:
      'Turns up to four factors into one risk score from 0 to 1. Each factor is scaled from 0 to 1, flipped if lower values mean more risk, and then averaged using your weights. GIS term: weighted overlay or multi-criteria analysis.',
    inputs: [
      { id: 'A', label: 'A', accepts: ['raster'] },
      { id: 'B', label: 'B', accepts: ['raster'], optional: true },
      { id: 'C', label: 'C', accepts: ['raster'], optional: true },
      { id: 'D', label: 'D', accepts: ['raster'], optional: true },
    ],
    defaults: {
      resultName: 'Combined score',
      weightA: 1, riskA: 'high', rangeA: '',
      weightB: 1, riskB: 'high', rangeB: '',
      weightC: 1, riskC: 'high', rangeC: '',
      weightD: 1, riskD: 'high', rangeD: '',
    },
    params: [
      { key: 'resultName', label: 'Result name', type: 'text', placeholder: 'For example Flood susceptibility' },
      // The same three settings for each of the four inputs
      ...['A', 'B', 'C', 'D'].flatMap((key) => [
        { key: `weight${key}`, label: `${key}: importance (weight)`, type: 'number', min: 0, step: 1 },
        {
          key: `risk${key}`,
          label: `${key}: which way is risky?`,
          type: 'select',
          options: [['high', 'Higher values mean more risk'], ['low', 'Lower values mean more risk']],
        },
        {
          key: `range${key}`,
          label: `${key}: from no risk to full risk`,
          type: 'text',
          placeholder: 'Automatic, or for example 0, 15',
          hint: key === 'A' ? 'Two values: where risk starts and where it is complete. Leave empty to use the data’s own range.' : undefined,
        },
      ]),
    ],
    summary: (d) =>
      ['A', 'B', 'C', 'D']
        .filter((k) => Number(d[`weight${k}`]) > 0)
        .map((k) => `${k}×${d[`weight${k}`]}`)
        .join(' + '),
  },
  RasterCalcNode: {
    produces: ['raster'],
    label: 'Raster Calculator',
    category: 'raster',
    icon: 'calculator',
    description: 'Advanced: do maths with up to four images, cell by cell. GIS term: map algebra or raster calculator.',
    inputs: [
      { id: 'A', label: 'A', accepts: ['raster'] },
      { id: 'B', label: 'B', accepts: ['raster'], optional: true },
      { id: 'C', label: 'C', accepts: ['raster'], optional: true },
      { id: 'D', label: 'D', accepts: ['raster'], optional: true },
    ],
    defaults: { expression: 'A - B' },
    params: [
      {
        key: 'expression',
        label: 'Expression',
        type: 'text',
        mono: true,
        placeholder: 'For example (A.nir - A.red) / (A.nir + A.red)',
        hint: 'A, B, C and D are the inputs (their first band). A2 is the second band of A, and A.nir its band named nir. You can use + - * / ** > < == and or, and the functions sqrt, abs, log, exp, min, max, where, clip and round.',
      },
    ],
    summary: (d) => d.expression || 'No expression',
  },
  SpectralIndexNode: {
    produces: ['raster'],
    accepts: ['raster'],
    label: 'Vegetation and Water Index',
    category: 'raster',
    icon: 'leaf',
    description: 'Measures how green (healthy plants), wet or built up each place is, from a satellite photo. GIS term: spectral index, such as NDVI.',
    defaults: { index: 'ndvi' },
    params: [{ key: 'index', label: 'Measure', type: 'select', options: INDICES }],
    summary: (d) => label(INDICES, d.index),
  },
  ReclassifyNode: {
    produces: ['raster'],
    accepts: ['raster'],
    label: 'Group into Classes',
    category: 'raster',
    icon: 'classify',
    description: 'Sorts values into a few named groups, like steepness into Low, Medium and High risk. GIS term: reclassify.',
    defaults: { method: 'manual', breaks: '15, 30', classes: 3, labels: 'Low, Medium, High' },
    params: [
      {
        key: 'method',
        label: 'Method',
        type: 'select',
        options: [['manual', 'I’ll choose the cut-off values'], ['equal', 'Equal sized ranges'], ['quantile', 'Equal number of places in each']],
      },
      { key: 'breaks', label: 'Cut-off values', type: 'text', placeholder: '15, 30', hidden: (d) => d.method !== 'manual', hint: 'Smallest first, separated by commas. Two values make three groups.' },
      { key: 'classes', label: 'Number of groups', type: 'number', min: 2, max: 12, step: 1, hidden: (d) => d.method === 'manual' },
      { key: 'labels', label: 'Group names', type: 'text', placeholder: 'Low, Medium, High' },
    ],
    summary: (d) => (d.method === 'manual' ? `Breaks ${d.breaks}` : `${d.classes} ${d.method} classes`),
  },
  UpscaleNode: {
    produces: ['raster'],
    accepts: ['raster', 'vector'],
    label: 'Change Resolution',
    category: 'raster',
    icon: 'grid',
    description:
      'Sets the cell size of a raster, finer or coarser (GIS: Resample). Connect shapes instead and it turns them into a raster with that cell size (GIS: Feature to Raster). Finer cells are blended from the original ones, so they look smoother but don’t hold any extra real detail.',
    defaults: { cellSize: 10, method: 'cubic', field: '' },
    params: [
      {
        key: 'cellSize',
        label: 'Output cell size (m)',
        type: 'number',
        min: 0.1,
        step: 5,
        hint: 'Smaller is finer. Ground height and slope data start at 30 m, and satellite photos at 10 m.',
      },
      {
        key: 'method',
        label: 'Resampling technique',
        type: 'select',
        options: [
          ['cubic', 'Cubic convolution · smooth (continuous data)'],
          ['bilinear', 'Bilinear · smooth, fast'],
          ['lanczos', 'Lanczos · sharpest edges'],
          ['nearest', 'Nearest · keeps exact values (classes)'],
          ['mode', 'Majority · for classes, when making cells bigger'],
          ['average', 'Average · when making cells bigger'],
        ],
        hint: 'Rasters of classes always use Nearest or Majority, so no new classes are invented.',
      },
      {
        key: 'field',
        label: 'Cell values from (shapes only)',
        type: 'text',
        placeholder: 'Optional attribute, for example shapeName',
        hint: 'Leave empty to mark every cell inside the shapes as 1.',
      },
    ],
    summary: (d) => `${d.cellSize ?? 10} m cells · ${d.method === 'bicubic' ? 'cubic' : d.method}`,
  },
  FilterNode: {
    accepts: ['table', 'vector', 'raster'],
    produces: ['table', 'vector', 'raster'],
    label: 'Filter',
    category: 'input',
    icon: 'filter',
    description:
      'Keeps only the rows that meet your conditions, like buildings taller than 20 m or districts named Kumasi, joined with AND or OR. Works on tables and vector data (keeps matching rows) and rasters (keeps matching cells, using the band names). Like df[(df[\'height\'] > 20) & (df[\'class\'] == \'tower\')] in Python.',
    // A row of column, comparison and value is too wide for a step card
    settingsInPanel: true,
    defaults: { conditions: '', match: 'all' },
    params: [
      {
        key: 'match',
        label: 'Keep rows that meet',
        type: 'segmented',
        options: [['all', 'All (AND)'], ['any', 'Any (OR)']],
      },
      {
        key: 'conditions',
        label: 'Conditions',
        type: 'conditions',
        hint: 'Numbers compare with >, ≥, <, ≤, = and ≠; text with =, ≠ and contains (not case sensitive); dates with all of them, written like 2026-12-05 (the whole day) or 2026-12-05 14:30.',
      },
    ],
    summary: (d) => {
      const list = filterConditions(d.conditions).filter((c) => c.column);
      if (!list.length) return 'No conditions yet';
      return list.map(conditionText).join(d.match === 'any' ? ' or ' : ' and ');
    },
  },
  DataStepsNode: {
    accepts: ['table', 'vector'],
    produces: ['table', 'vector'],
    label: 'Data steps',
    category: 'process',
    icon: 'calculator',
    description:
      'Calculations and clean-up for a table or shapes, kept in one place: new columns, values like the average height, keeping rows, filling gaps, renaming, changing the type of a column (like a time in milliseconds to a readable date), summarising by group and sorting. Edit them in the Data tab under the canvas.',
    settingsInPanel: true,
    defaults: { steps: '' },
    params: [{ key: 'steps', label: 'Steps', type: 'datasteps' }],
    summary: (d) => {
      const steps = parseSteps(d.steps);
      if (!steps.length) return 'No steps yet';
      return `${steps.length} step${steps.length === 1 ? '' : 's'}: ${steps.slice(0, 2).map(stepWords).join('; ')}`;
    },
  },
  JoinNode: {
    produces: ['table', 'vector'],
    label: 'Join',
    category: 'process',
    icon: 'join',
    description:
      'Puts two datasets together. By location: each Left row gets the columns of the Right shapes it touches, sits within, contains or is nearest to (a spatial join, gpd.sjoin). By column: rows whose values match, like a district code in a table and in the shapes (left.merge(right)). Summarise matches gives one row per Left feature with a count or an average, like the number of buildings in each district.',
    inputs: [
      { id: 'left', label: 'Left', accepts: ['vector', 'table'] },
      { id: 'right', label: 'Right', accepts: ['vector', 'table'] },
    ],
    settingsInPanel: true,
    defaults: { joinBy: 'location', predicate: 'intersects', maxDistance: 0, leftColumn: '', rightColumn: '', how: 'inner', summarise: 'none', summaryColumn: '' },
    params: [
      { key: 'joinBy', label: 'Join by', type: 'segmented', options: [['location', 'Location'], ['column', 'Matching column']] },
      { key: 'predicate', label: 'Left rows that', type: 'select', options: JOIN_PREDICATES, hidden: (d) => d.joinBy === 'column' },
      {
        key: 'maxDistance',
        label: 'No further than (m)',
        type: 'number',
        min: 0,
        step: 10,
        hint: '0 means any distance.',
        hidden: (d) => d.joinBy === 'column' || d.predicate !== 'nearest',
      },
      { key: 'leftColumn', label: 'Left column', type: 'column', input: 'left', noneLabel: 'Choose a column', hidden: (d) => d.joinBy !== 'column' },
      { key: 'rightColumn', label: 'Right column', type: 'column', input: 'right', noneLabel: 'Choose a column', hidden: (d) => d.joinBy !== 'column' },
      { key: 'summarise', label: 'Summarise matches', type: 'select', options: JOIN_SUMMARIES },
      { key: 'summaryColumn', label: 'Of the Right column', type: 'column', input: 'right', noneLabel: 'Choose a column', hidden: (d) => ['none', 'count'].includes(d.summarise ?? 'none') },
      {
        key: 'how',
        label: 'Keep',
        type: 'select',
        options: [['inner', 'Only rows that match'], ['left', 'Every Left row'], ['right', 'Every Right row']],
        hidden: (d) => (d.summarise ?? 'none') !== 'none',
      },
    ],
    summary: (d) =>
      d.joinBy === 'column'
        ? d.leftColumn && d.rightColumn ? `${d.leftColumn} = ${d.rightColumn}` : 'Choose the columns to match'
        : label(JOIN_PREDICATES, d.predicate ?? 'intersects'),
  },
  ReprojectNode: {
    accepts: ['raster', 'vector'],
    produces: ['raster', 'vector'],
    label: 'Change Coordinate System',
    category: 'raster',
    icon: 'globe',
    description:
      'Converts a raster or vector data to another coordinate system, for example from latitude and longitude to UTM metres, or to a national grid. Vector data stays in latitude and longitude on the map, with a GeoPackage download in the new system. GIS term: project or reproject (CRS).',
    defaults: { targetCrs: 'utm', epsg: '', method: 'bilinear' },
    params: [
      { key: 'targetCrs', label: 'Convert to', type: 'select', options: CRS_TARGETS },
      {
        key: 'epsg',
        label: 'EPSG code',
        type: 'text',
        placeholder: 'For example 32630 (UTM zone 30N) or 27700 (British National Grid)',
        hidden: (d) => d.targetCrs !== 'custom',
        hint: 'Look codes up at epsg.io.',
      },
      {
        key: 'method',
        label: 'Resampling technique (rasters)',
        type: 'select',
        options: [
          ['bilinear', 'Bilinear · smooth (continuous data)'],
          ['cubic', 'Cubic convolution · smoother'],
          ['nearest', 'Nearest · keeps exact values'],
        ],
        hint: 'Rasters of classes always use Nearest, so no new classes are invented. Terrain steps need metres, so use UTM or a national grid before them.',
      },
    ],
    summary: (d) => (d.targetCrs === 'custom' ? `To EPSG:${d.epsg || '?'}` : label(CRS_TARGETS, d.targetCrs)),
  },
  ClipRasterNode: {
    produces: ['raster', 'vector'],
    label: 'Cut with Outline',
    category: 'raster',
    icon: 'crop',
    description: 'Cuts an image, roads, rivers, buildings or other shapes with an outline, keeping either what is inside it or what is outside it. Connect what you want to cut to Data, and the outline to Mask. Shapes crossing the outline can be cut at it, kept whole or left out. GIS terms: clip, erase and select by location.',
    // The Data input keeps the id 'raster' so workflows saved earlier still connect to it.
    inputs: [
      { id: 'raster', label: 'Data', accepts: ['raster', 'vector'] },
      { id: 'mask', label: 'Mask', accepts: ['vector'] },
    ],
    defaults: { keep: 'inside', crossing: 'cut', crop: true },
    params: [
      { key: 'keep', label: 'Keep', type: 'segmented', options: [['inside', 'Inside'], ['outside', 'Outside']] },
      {
        key: 'crossing',
        label: 'Shapes crossing the outline',
        type: 'select',
        options: CROSSING,
        hint: 'Only applies to shapes. Images are always cut at the outline.',
      },
      { key: 'crop', label: 'Trim away the empty edges', type: 'toggle', hint: 'Only applies to images.' },
    ],
    summary: (d) =>
      `Only what is ${d.keep === 'outside' ? 'outside' : 'inside'} the outline${d.crossing && d.crossing !== 'cut' ? `, crossing shapes ${d.crossing === 'whole' ? 'kept whole' : 'left out'}` : ''}`,
  },
  ZonalStatsNode: {
    produces: ['vector'],
    label: 'Average per Area',
    category: 'raster',
    icon: 'table',
    description: 'Works out the average (or highest, lowest and so on) value inside each area, like greenness per district. Makes a map and a spreadsheet table (CSV). GIS term: zonal statistics.',
    inputs: [
      { id: 'raster', label: 'Raster', accepts: ['raster'] },
      { id: 'zones', label: 'Zones', accepts: ['vector'] },
    ],
    defaults: { stat: 'mean', band: 1 },
    params: [
      { key: 'stat', label: 'Show', type: 'select', options: STATS },
      { key: 'band', label: 'Band', type: 'number', min: 1, step: 1 },
    ],
    summary: (d) => `${label(STATS, d.stat)} of band ${d.band}`,
  },

  // Styling

  ColourMapNode: {
    produces: ['raster'],
    accepts: ['raster'],
    label: 'Colour Map',
    category: 'process',
    icon: 'palette',
    description: 'Changes the colours of an image result, like green to brown "terrain" colours for ground height. The data itself stays the same.',
    defaults: { colormap: 'terrain', reverse: false, stretch: 'auto', min: '', max: '', band: 1, hillshade: false },
    params: [
      { key: 'colormap', label: 'Colour map', type: 'colormap' },
      { key: 'reverse', label: 'Reverse colours', type: 'toggle' },
      {
        key: 'stretch',
        label: 'Value range',
        type: 'select',
        options: [['auto', 'Automatic (ignores outliers)'], ['minmax', 'Lowest to highest value'], ['custom', 'Custom']],
      },
      { key: 'min', label: 'Min value', type: 'number', hidden: (d) => d.stretch !== 'custom' },
      { key: 'max', label: 'Max value', type: 'number', hidden: (d) => d.stretch !== 'custom' },
      { key: 'band', label: 'Band', type: 'number', min: 1, step: 1, hint: 'For rasters with several bands. In a Sentinel-2 photo, for example, 4 is near infrared.' },
      {
        key: 'hillshade',
        label: 'Add hillshade relief',
        type: 'toggle',
        hint: 'Shades the colours with the terrain’s shadows. Works best with ground height.',
      },
    ],
    summary: (d) => `${d.colormap}${d.reverse ? ' (reversed)' : ''}${d.hillshade ? ' · with relief' : ''}`,
  },

  // Shape tools (vectors)

  BufferNode: {
    produces: ['vector'],
    accepts: ['vector'],
    label: 'Zone Around (Buffer)',
    category: 'vector',
    icon: 'buffer',
    description: 'Draws a zone a set distance around shapes, like 500 m either side of a river. Negative distances shrink areas. GIS term: buffer.',
    defaults: { distance: 1000, dissolve: false },
    params: [
      { key: 'distance', label: 'Distance (m)', type: 'number', step: 100 },
      { key: 'dissolve', label: 'Merge overlapping zones', type: 'toggle' },
    ],
    summary: (d) => `${Number(d.distance).toLocaleString()} m${d.dissolve ? ' · merged' : ''}`,
  },
  DistanceNode: {
    produces: ['raster'],
    label: 'Distance to Features',
    category: 'vector',
    icon: 'ruler',
    description:
      'Distance in metres from every place to the nearest feature, like the nearest river or road. Connect an Outline or an image to Area to set the extent. GIS term: Euclidean distance.',
    inputs: [
      { id: 'features', label: 'Features', accepts: ['vector'] },
      { id: 'extent', label: 'Area', accepts: ['raster', 'vector', 'area'], optional: true },
    ],
    defaults: {},
    params: [],
    summary: () => 'Metres to the nearest feature',
  },
  DissolveNode: {
    produces: ['vector'],
    accepts: ['vector'],
    label: 'Merge Shapes',
    category: 'vector',
    icon: 'merge',
    description: 'Joins shapes into one, or one per group, like districts into regions. GIS term: dissolve.',
    defaults: { field: '' },
    params: [{ key: 'field', label: 'Group by (optional)', type: 'text', placeholder: 'Optional, for example shapeName' }],
    summary: (d) => (d.field ? `By ${d.field}` : 'Merge all'),
  },
};
