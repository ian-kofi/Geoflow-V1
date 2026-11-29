// Pure helpers for reading workflow files written by other tools ("drafts"). No React, so Node can check them.

export const COLUMN_GAP = 360;
export const ROW_GAP = 320;

/** Renames a draft's fields to GeoFlow's: params to data, from and to to source and target, input to targetHandle. */
export function normaliseWorkflow({ nodes = [], edges = [] }) {
  return {
    nodes: nodes.map((n) => ({ ...n, data: n.data ?? n.params })),
    edges: edges.map((e) => ({
      ...e,
      source: e.source ?? e.from,
      target: e.target ?? e.to,
      targetHandle: e.targetHandle ?? e.input,
    })),
  };
}

const hasPosition = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y);

/**
 * Gives every node a position. Nodes that have one keep it. The rest go in columns by depth
 * (no inputs is depth 0, otherwise one more than the deepest parent), and down the column in file order.
 */
export function placeNodes(nodes, edges) {
  const parents = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) parents.get(e.target)?.push(e.source);

  const depths = new Map();
  const visiting = new Set();
  const depthOf = (id) => {
    if (depths.has(id)) return depths.get(id);
    // A cycle or a missing parent counts as depth 0 rather than looping forever.
    if (visiting.has(id) || !parents.has(id)) return 0;
    visiting.add(id);
    const depth = Math.max(-1, ...parents.get(id).map((p) => (visiting.has(p) ? -1 : depthOf(p)))) + 1;
    visiting.delete(id);
    depths.set(id, depth);
    return depth;
  };

  const rows = new Map();
  return nodes.map((n) => {
    if (hasPosition(n.position)) return n;
    const depth = depthOf(n.id);
    const row = rows.get(depth) ?? 0;
    rows.set(depth, row + 1);
    return { ...n, position: { x: depth * COLUMN_GAP, y: row * ROW_GAP } };
  });
}
