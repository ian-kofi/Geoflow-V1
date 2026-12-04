/**
 * The choices in the Make a map assistant (Satellite photo, Hills and valleys, Flood risk and
 * so on). Each `build` makes an ordinary workflow for the picked place, so people can open it
 * up, see how it works and change it. The assistant then runs its Image Output node.
 *
 * Each recipe has a title, a description and a rough time shown in the dialog, and an icon
 * name from components/Icon.jsx.
 */
import { createNode, NODE_TYPES } from '../nodes/registry.js';

/** A connection between two nodes, optionally into a named input such as "mask". */
function edge(source, target, targetHandle) {
  return {
    id: `e_${source.id}_${target.id}${targetHandle ? `_${targetHandle}` : ''}`,
    source: source.id,
    target: target.id,
    ...(targetHandle ? { targetHandle } : {}),
  };
}

const COL = 330;   // horizontal space between columns of nodes on the canvas

/** Outline settings that suit the place: official borders for a country, or the town's own outline. */
function outlineFor(place, detail = 0) {
  return place.isCountry ? { boundarySource: 'geoboundaries', boundaryAdminLevel: detail } : { boundarySource: 'city' };
}

/** A satellite zoom level that gives a sharp picture of the place without taking forever. Bigger places get a lower zoom. */
function zoomFor(place) {
  const [s, n, w, e] = place.bbox ?? [0, 1, 0, 1];
  const span = Math.max(n - s, e - w, 0.005);
  return Math.min(15, Math.max(5, Math.round(Math.log2(360 / span)) + 2));
}

/** How every recipe starts: a Place node connected to an Outline node. */
function start(place, detail = 0) {
  const location = createNode('LocationNode', { x: 0, y: 120 }, { location: place.name, place });
  const outline = createNode('BoundaryNode', { x: COL, y: 120 }, outlineFor(place, detail));
  return { location, outline };
}

/**
 * How every recipe ends: an Image Output node after `last`, with the map's title. Image Output only
 * shows finished pictures, so a result that isn't one goes through Combine Layers first, drawn
 * over the outline with its legend.
 */
function finish(nodes, edges, last, title, outline) {
  let picture = last;
  const added = [];
  if (!NODE_TYPES[last.type].produces.includes('image')) {
    picture = createNode('CompositeNode', { x: last.position.x + COL, y: 60 }, { alpha: 1 });
    added.push(picture);
    edges = [...edges, edge(outline, picture), ...(last === outline ? [] : [edge(last, picture)])];
  }
  const output = createNode('OutputImageNode', { x: picture.position.x + COL, y: 60 }, { title });
  return { nodes: [...nodes, ...added, output], edges: [...edges, edge(picture, output)], outputId: output.id };
}

/** A satellite photo with one kind of map feature (roads, rivers and so on) drawn on top. */
function featuresOnPhoto(place, layerType, title) {
  const { location, outline } = start(place);
  const photo = createNode('SatelliteNode', { x: COL * 2, y: -60 }, { satelliteZoom: zoomFor(place), clipToBoundary: true });
  const features = createNode('LayerNode', { x: COL * 2, y: 280 }, { layerType });
  const combined = createNode('CompositeNode', { x: COL * 3, y: 80 }, { alpha: 0.85 });
  return finish(
    [location, outline, photo, features, combined],
    [edge(location, outline), edge(outline, photo), edge(outline, features), edge(outline, combined), edge(photo, combined), edge(features, combined)],
    combined,
    title,
        outline,
      );
}

/** A ground height node fed by the outline, used by every terrain recipe. */
function elevation(place, location, outline) {
  const dem = createNode('StacNode', { x: COL * 2, y: 120 }, { collection: 'cop-dem-glo-30' });
  return { dem, edges: [edge(location, outline), edge(outline, dem)] };
}

export const RECIPES = [
  {
    id: 'photo',
    title: 'Satellite photo',
    description: 'A clear photo from above, framed to your place.',
    icon: 'satellite',
    time: 'about 10 seconds',
    build: (place) => {
      const { location, outline } = start(place);
      const photo = createNode('SatelliteNode', { x: COL * 2, y: 120 }, { satelliteZoom: zoomFor(place), clipToBoundary: true });
      return finish([location, outline, photo], [edge(location, outline), edge(outline, photo)], photo, `Satellite photo · ${place.name}`, outline);
    },
  },
  {
    id: 'terrain',
    title: 'Hills and valleys',
    description: 'Ground height in colour with shaded hills, like a relief map.',
    icon: 'mountain',
    time: 'about 15 seconds',
    build: (place) => {
      const { location, outline } = start(place);
      const { dem, edges } = elevation(place, location, outline);
      const cut = createNode('ClipRasterNode', { x: COL * 3, y: 120 });
      const colours = createNode('ColourMapNode', { x: COL * 4, y: 120 }, { colormap: 'terrain', hillshade: true, stretch: 'minmax' });
      return finish(
        [location, outline, dem, cut, colours],
        [...edges, edge(dem, cut, 'raster'), edge(outline, cut, 'mask'), edge(cut, colours)],
        colours,
        `Hills and valleys · ${place.name}`,
        outline,
      );
    },
  },
  {
    id: 'slopes',
    title: 'Steep slopes',
    description: 'Flat, gentle and steep ground, for things like landslide or building risk.',
    icon: 'activity',
    time: 'about 20 seconds',
    build: (place) => {
      const { location, outline } = start(place);
      const { dem, edges } = elevation(place, location, outline);
      const slope = createNode('SlopeNode', { x: COL * 3, y: 120 });
      const cut = createNode('ClipRasterNode', { x: COL * 4, y: 120 });
      const groups = createNode('ReclassifyNode', { x: COL * 5, y: 120 }, { breaks: '5, 15, 30', labels: 'Flat, Gentle, Steep, Very steep' });
      return finish(
        [location, outline, dem, slope, cut, groups],
        [...edges, edge(dem, slope), edge(slope, cut, 'raster'), edge(outline, cut, 'mask'), edge(cut, groups)],
        groups,
        `Steep slopes · ${place.name}`,
        outline,
      );
    },
  },
  {
    id: 'flood',
    title: 'Flood risk',
    description: 'Low, Moderate and High flood susceptibility from terrain, rivers and past flooding.',
    icon: 'droplet',
    time: 'about a minute for a town or district',
    build: (place) => {
      const { location, outline } = start(place);
      const { dem, edges } = elevation(place, location, outline);
      // Rivers from OpenStreetMap, so big rivers that start outside the area still count (like York's Ouse).
      const rivers = createNode('LayerNode', { x: COL * 2, y: -220 }, { layerType: 'rivers' });
      // HAND is worked out on the whole rectangle around the place (so the edges are less of a problem)
      // and cut to the outline afterwards. Streams traced from the terrain are added where the land has
      // enough relief for them to be reliable.
      const hand = createNode('HandNode', { x: COL * 3, y: -40 }, { minArea: 1, terrainStreams: 'auto' });
      const handCut = createNode('ClipRasterNode', { x: COL * 4, y: -40 });
      const slope = createNode('SlopeNode', { x: COL * 3, y: 300 });
      const water = createNode('StacNode', { x: COL * 2, y: 480 }, { collection: 'jrc-gsw' });
      const overlay = createNode('WeightedOverlayNode', { x: COL * 5, y: 120 }, {
        resultName: 'Flood susceptibility',
        weightA: 5, riskA: 'low', rangeA: '0, 10',    // 0 m above the river is full risk, 10 m or more is none
        weightB: 2, riskB: 'low', rangeB: '0, 8',     // flat ground holds water
        weightC: 3, riskC: 'high', rangeC: '0, 25',   // underwater in 25% or more of observations since 1984 is full risk
        weightD: 0,
      });
      const zones = createNode('ReclassifyNode', { x: COL * 6, y: 120 }, {
        method: 'manual', breaks: '0.4, 0.65', labels: 'Low, Moderate, High',
      });
      // Flood maps usually use blues, pale for low and dark for high.
      const colours = createNode('ColourMapNode', { x: COL * 7, y: 120 }, { colormap: 'YlGnBu' });
      return finish(
        [location, outline, dem, rivers, hand, handCut, slope, water, overlay, zones, colours],
        [
          ...edges,
          edge(outline, rivers),
          edge(dem, hand, 'dem'),
          edge(rivers, hand, 'rivers'),
          edge(hand, handCut, 'raster'),
          edge(outline, handCut, 'mask'),
          edge(dem, slope),
          edge(outline, water),
          edge(handCut, overlay, 'A'),
          edge(slope, overlay, 'B'),
          edge(water, overlay, 'C'),
          edge(overlay, zones),
          edge(zones, colours),
        ],
        colours,
        `Flood susceptibility · ${place.name}`,
        outline,
      );
    },
  },
  {
    id: 'green',
    title: 'How green it is',
    description: 'Plant health from recent satellite photos: green is lush, red is bare or built up.',
    icon: 'leaf',
    time: '1 to 3 minutes for a town or district, around 5 minutes for a whole country',
    build: (place) => {
      const { location, outline } = start(place);
      const photos = createNode('StacNode', { x: COL * 2, y: 120 }, { collection: 'sentinel-2-l2a' });
      const green = createNode('SpectralIndexNode', { x: COL * 3, y: 120 }, { index: 'ndvi' });
      const cut = createNode('ClipRasterNode', { x: COL * 4, y: 120 });
      return finish(
        [location, outline, photos, green, cut],
        [edge(location, outline), edge(outline, photos), edge(photos, green), edge(green, cut, 'raster'), edge(outline, cut, 'mask')],
        cut,
        `How green is ${place.name}?`,
        outline,
      );
    },
  },
  {
    id: 'roads',
    title: 'Roads',
    description: 'Roads drawn over a satellite photo.',
    icon: 'layers',
    time: '1 to 3 minutes',
    build: (place) => featuresOnPhoto(place, place.isCountry ? 'highways' : 'roads', `Roads · ${place.name}`),
  },
  {
    id: 'rivers',
    title: 'Rivers and streams',
    description: 'Rivers and streams drawn over a satellite photo.',
    icon: 'waves',
    time: '1 to 3 minutes',
    build: (place) => featuresOnPhoto(place, 'waterways', `Rivers and streams · ${place.name}`),
  },
  {
    id: 'contours',
    title: 'Contour lines',
    description: 'Lines of equal height, like a hiking map.',
    icon: 'hillshade',
    time: 'about 20 seconds',
    build: (place) => {
      const { location, outline } = start(place);
      const { dem, edges } = elevation(place, location, outline);
      const lines = createNode('ContourNode', { x: COL * 3, y: 120 }, { interval: place.isCountry ? 100 : 10 });
      const inside = createNode('ClipRasterNode', { x: COL * 4, y: 120 });
      return finish(
        [location, outline, dem, lines, inside],
        [...edges, edge(dem, lines), edge(lines, inside, 'raster'), edge(outline, inside, 'mask')],
        inside,
        `Contour lines · ${place.name}`,
        outline,
      );
    },
  },
  {
    id: 'borders',
    title: 'Regions and borders',
    description: 'The outline of your place, divided into its regions (for countries).',
    icon: 'boundary',
    time: 'about 5 seconds',
    build: (place) => {
      const { location, outline } = start(place, place.isCountry ? 1 : 0);
      return finish([location, outline], [edge(location, outline)], outline, `${place.isCountry ? 'Regions of' : 'Outline of'} ${place.name}`, outline);
    },
  },
];
