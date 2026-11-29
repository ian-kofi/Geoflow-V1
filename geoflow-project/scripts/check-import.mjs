// Checks the draft import helpers. Run with: node scripts/check-import.mjs
import assert from 'node:assert/strict';
import { COLUMN_GAP, ROW_GAP, normaliseWorkflow, placeNodes } from '../src/workflow/importFormat.js';

const at = (nodes, id) => nodes.find((n) => n.id === id).position;

// A node with a position keeps it, and one without gets placed.
let out = placeNodes([{ id: 'a', position: { x: 5, y: 7 } }, { id: 'b' }], []);
assert.deepEqual(at(out, 'a'), { x: 5, y: 7 });
assert.deepEqual(at(out, 'b'), { x: 0, y: 0 });

// A two level chain goes left to right, and siblings stack in file order.
out = placeNodes([{ id: 'a' }, { id: 'c' }, { id: 'b' }], [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]);
assert.deepEqual(at(out, 'a'), { x: 0, y: 0 });
assert.deepEqual(at(out, 'b'), { x: COLUMN_GAP, y: 0 });
assert.deepEqual(at(out, 'c'), { x: 2 * COLUMN_GAP, y: 0 });
out = placeNodes([{ id: 'a' }, { id: 'b' }], []);
assert.deepEqual(at(out, 'b'), { x: 0, y: ROW_GAP });

// A cycle and a connection to a missing node finish without throwing.
out = placeNodes([{ id: 'a' }, { id: 'b' }], [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }, { source: 'x', target: 'a' }]);
assert.ok(out.every((n) => Number.isFinite(n.position.x) && Number.isFinite(n.position.y)));

// GeoFlow's own format passes through the normaliser unchanged.
const own = { nodes: [{ id: 'a', data: { k: 1 } }], edges: [{ id: 'e', source: 'a', target: 'b', targetHandle: 'raster' }] };
assert.deepEqual(normaliseWorkflow(own), own);

// A draft in the agent format (params, from, to, input, no positions), shaped like the Ghana one: 8 nodes, 9 edges.
const node = (id, type, params = {}) => ({ id, type, params });
const draftFile = {
  nodes: [
    node('outline', 'BoundaryNode', { boundaryAdminLevel: '2' }),
    node('stac', 'StacNode', { collection: 'landsat-c2-l2' }),
    node('clip', 'ClipRasterNode'),
    node('red', 'BandNode'),
    node('nir', 'BandNode'),
    node('ndvi', 'BandMathNode'),
    node('zonal', 'ZonalStatsNode', { stat: 'mean' }),
    node('map', 'FinalMapNode'),
  ],
  edges: [
    { from: 'stac', to: 'clip', input: 'raster' },
    { from: 'outline', to: 'clip', input: 'outline' },
    { from: 'clip', to: 'red' },
    { from: 'clip', to: 'nir' },
    { from: 'red', to: 'ndvi', input: 'a' },
    { from: 'nir', to: 'ndvi', input: 'b' },
    { from: 'ndvi', to: 'zonal', input: 'raster' },
    { from: 'outline', to: 'zonal', input: 'zones' },
    { from: 'zonal', to: 'map' },
  ],
};
const draft = normaliseWorkflow(draftFile);
assert.equal(draft.nodes.length, 8);
assert.equal(draft.edges.length, 9);
assert.ok(draft.edges.every((e) => e.source && e.target));
assert.equal(draft.nodes.find((n) => n.type === 'BoundaryNode').data.boundaryAdminLevel, '2');
assert.equal(draft.nodes.find((n) => n.type === 'StacNode').data.collection, 'landsat-c2-l2');
assert.ok(placeNodes(draft.nodes, draft.edges).every((n) => Number.isFinite(n.position.x) && Number.isFinite(n.position.y)));

console.log('import checks passed');
