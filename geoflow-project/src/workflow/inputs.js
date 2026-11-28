/**
 * Checks that a node has the right kind of data coming in before it's sent to the backend, so a
 * node with nothing connected (or with shapes plugged into something that needs a raster) waits
 * instead of running and failing.
 *
 * A node type lists what it accepts in `accepts` (one input) or in each of its `inputs`. The
 * field names match the ones the backend reads in spatial/common.py and main.py.
 */

const KINDS = {
  raster: { label: 'a raster, like ground height, Steepness or NDVI', test: (r) => r.rasterPath },
  vector: {
    label: 'shapes, like an Outline, Map Features or Your Own File',
    test: (r) => r.vectorPath || r.layerGeojsonPath || r.boundaryShpPath,
  },
  outline: { label: 'an Outline', test: (r) => r.boundaryShpPath },
  place: { label: 'a Place', test: (r) => r.location || r.place },
  area: {
    label: 'a Place or an Outline',
    test: (r) => r.place || r.boundaryBounds || r.vectorBounds || r.rasterBounds || r.satelliteBounds,
  },
  image: { label: 'a node that makes a picture', test: (r) => r.outputImageUrl },
};

// The four kinds shown on the connector dots, each with its own colour (--kind-* in index.css).
// An outline is a polygon, so it shows as vector; an area can come from a place or from shapes.
const SHOWN_AS = { raster: ['raster'], vector: ['vector'], outline: ['vector'], place: ['place'], area: ['place', 'vector'], image: ['image'] };
export const KIND_NAMES = { raster: 'Raster', vector: 'Vector', place: 'Place', image: 'Picture' };

/** The kinds to show on a dot, in a fixed order, from an `accepts` or `produces` list. */
export function shownKinds(kinds = []) {
  const set = new Set(kinds.flatMap((k) => SHOWN_AS[k]));
  return Object.keys(KIND_NAMES).filter((k) => set.has(k));
}

/** What a node gives out: after a run, the kinds its result really holds (a file is raster or vector). */
export function producedKinds(def, result) {
  const actual = result ? (def.produces ?? []).filter((k) => KINDS[k].test(result)) : [];
  return shownKinds(actual.length ? actual : def.produces);
}

/**
 * The one kind of data flowing along a connection, for its colour, or null if it could still be
 * more than one (a file that hasn't been loaded yet, for example).
 */
export function edgeKind(sourceDef, sourceResult, targetDef, targetHandle) {
  const given = producedKinds(sourceDef, sourceResult);
  if (given.length === 1) return given[0];
  const input = targetDef.inputs?.find((i) => i.id === targetHandle);
  const taken = shownKinds(input ? input.accepts : targetDef.accepts);
  const both = given.filter((k) => taken.includes(k));
  return both.length === 1 ? both[0] : null;
}

const describe = (accepts) => accepts.map((k) => KINDS[k].label).join(', or ');
const fits = (result, accepts) => accepts.some((k) => KINDS[k].test(result));

/**
 * Why the node can't run yet, or null if its inputs are fine. `parentOutputs` are the connected
 * results, each with `_input` naming the input it's plugged into (for nodes with named inputs).
 */
export function missingInput(def, parentOutputs) {
  if (def.inputs) {
    for (const input of def.inputs) {
      if (!input.accepts) continue;
      const here = parentOutputs.filter((r) => r._input === input.id);
      if (!here.length) {
        if (input.optional) continue;
        return `Connect ${describe(input.accepts)} to ${input.label}.`;
      }
      if (!here.some((r) => fits(r, input.accepts))) {
        return `${input.label} needs ${describe(input.accepts)}. What's connected there doesn't provide it.`;
      }
    }
    return null;
  }
  if (!def.accepts) return null;
  if (!parentOutputs.length) return `Connect ${describe(def.accepts)}.`;
  if (!parentOutputs.some((r) => fits(r, def.accepts))) {
    return `Needs ${describe(def.accepts)}. What's connected doesn't provide it.`;
  }
  if (def.requires && !parentOutputs.some((r) => fits(r, def.requires))) return `Also connect ${describe(def.requires)}.`;
  return null;
}

/**
 * Whether a connection can be drawn: what the source gives has to be something the target's
 * input takes. A node or input with no rule takes anything.
 */
export function canConnect(sourceDef, sourceResult, targetDef, targetHandle) {
  const input = targetDef.inputs?.find((i) => i.id === targetHandle);
  const taken = shownKinds(input ? input.accepts : targetDef.accepts);
  const given = producedKinds(sourceDef, sourceResult);
  return !taken.length || !given.length || given.some((k) => taken.includes(k));
}
