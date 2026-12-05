/**
 * Writes NODES.md, the catalogue of every node, from the node definitions the app itself uses
 * (src/nodes/registry.js and spatialNodes.js), so it can't drift from what GeoFlow really has.
 *
 *   npm run catalogue              rewrite NODES.md (this also runs before every build)
 *   npm run catalogue -- --check   fail if NODES.md is out of date, without changing it
 *
 * When the backend sits next to this folder, it also checks that every node type has backend
 * code and every setting is one the backend reads, since a setting missing from the backend's
 * list is silently ignored.
 *
 * The node files import .jsx components, so they're loaded through Vite, the same way the app is.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const load = (file) => vite.ssrLoadModule(file);
const { CATEGORIES, NODE_TYPES } = await load('/src/nodes/registry.js');
const { STEP_TYPES } = await load('/src/workflow/dataSteps.js');
const or = (list) => `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`;
const { COLORMAPS } = await load('/src/colormaps.js');
const { RECIPES } = await load('/src/workflow/recipes.js');
const { TEMPLATES } = await load('/src/workflow/templates.js');
await vite.close();

const OUT = path.resolve('NODES.md');
const BACKEND = path.resolve('../geoflow-backend');

// The data types in `accepts` and `produces` (see src/workflow/inputs.js)
const KIND_TEXT = {
  raster: 'Raster',
  vector: 'Vector',
  outline: 'Vector (an outline: polygons)',
  place: 'Place',
  area: 'Place or Vector (an area)',
  image: 'Picture',
  table: 'Table (DataFrame)',
};

function kinds(list) {
  for (const k of list) if (!KIND_TEXT[k]) throw new Error(`Unknown data type "${k}". Add it to KIND_TEXT.`);
  // Next to other types, an area is just a place or vector, and an outline is a vector, so
  // don't name vector twice
  const expanded = list.flatMap((k) => (k === 'area' && list.length > 1 ? ['place', 'vector'] : [k]));
  const words = [...new Set(expanded.filter((k) => !(k === 'outline' && expanded.includes('vector'))))].map((k) => KIND_TEXT[k]);
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0];
}

const code = (v) => `\`${v}\``;
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The values a setting can take, in words. */
function allowed(p) {
  switch (p.type) {
    case 'select':
    case 'segmented':
      return p.options.map(([v, label]) => `${code(v)} ${label}`).join('<br>');
    case 'number':
    case 'slider': {
      const range = p.min != null && p.max != null ? `${p.min} to ${p.max}` : p.min != null ? `${p.min} or more` : p.max != null ? `up to ${p.max}` : 'any number';
      return `Number, ${range}${p.step != null && p.step !== 'any' ? `, in steps of ${p.step}` : ''}${p.percent ? ' (shown as a percentage)' : ''}`;
    }
    case 'refresh':
      return 'Any text. The Download again button changes it, which fetches the data afresh';
    case 'color':
      return 'A colour written as #rrggbb. Empty uses the default';
    case 'compass':
      return `Degrees clockwise from north, 0 to 355, in steps of ${p.step ?? 5}`;
    case 'elevation':
      return `Degrees above the horizon, ${p.min ?? 1} to ${p.max ?? 90}, in steps of ${p.step ?? 1}`;
    case 'toggle':
      return '`true` or `false`';
    case 'date':
      return 'A date, YYYY-MM-DD';
    case 'colormap':
      return `One of ${Object.keys(COLORMAPS).length} colour maps: ${Object.keys(COLORMAPS).map(code).join(', ')}`;
    case 'text':
      return `Text${p.placeholder ? `, for example ${code(p.placeholder.replace(/^(Optional, )?for example /i, ''))}` : ''}`;
    case 'place':
      return 'A place name, picked from the search list';
    case 'file':
      return `A file: ${p.accept}`;
    case 'folder':
      return 'A folder of files';
    case 'conditions':
      return 'Conditions as a JSON list: `[{"column": "price", "op": ">", "value": "500000"}]`. op is one of >, >=, <, <=, =, !=, contains, empty, notempty';
    case 'layers':
      return 'The layer stack as a JSON list, top first: `[{"id": "<node id>", "visible": true, "opacity": 0.55, "blend": "normal" or "multiply"}]`. Empty means the usual order';
    case 'column':
      return 'One column name, from the connected layers, or empty for none';
    case 'columns':
      return 'Column names to keep, as a JSON list like `["height", "lat"]`. Empty keeps every column; `[]` keeps none';
    case 'datasteps':
      return `The steps as a JSON list, each with an \`id\`, a \`type\` (${or(STEP_TYPES.map(([t, label]) => `\`${t}\` for ${label}`))}) and the settings for that type, like \`[{"id": "s1", "type": "sort", "column": "height", "descending": true}]\`. Empty means no steps`;
    default:
      throw new Error(`Unknown setting type "${p.type}" on ${p.key}. Describe it in allowed().`);
  }
}

function defaultValue(def, p) {
  const v = def.defaults?.[p.key];
  if (v === undefined || v === '') return '';
  return code(typeof v === 'object' ? JSON.stringify(v) : v);
}

/** Every template and Make a map recipe, built for a sample place, with a name to point to. */
function sampleWorkflows() {
  const place = { name: 'Accra', displayName: 'Accra, Ghana', id: 1, osmType: 'relation', lat: 5.56, lon: -0.2, bbox: [5.5, 5.7, -0.3, -0.1], isCountry: false, kind: 'city' };
  return [
    ...TEMPLATES.map((t) => ({ name: `the **${t.name}** template`, ...t.build() })),
    ...RECIPES.map((r) => ({ name: `the Make a map **${r.title}** map`, ...r.build(place) })),
  ];
}

/** A short example: where the node sits in a real template or recipe, or else what it can connect to. */
function example(type, def, workflows) {
  for (const wf of workflows) {
    const node = wf.nodes.find((n) => n.type === type);
    if (!node) continue;
    const label = (id) => NODE_TYPES[wf.nodes.find((n) => n.id === id).type].label;
    const ins = wf.edges.filter((e) => e.target === node.id).map((e) => label(e.source) + (e.targetHandle && def.inputs ? ` (into ${def.inputs.find((i) => i.id === e.targetHandle)?.label})` : ''));
    const outs = wf.edges.filter((e) => e.source === node.id).map((e) => label(e.target));
    const chain = [ins.length ? ins.join(' + ') : null, `**${def.label}**`, outs.length ? outs.join(', ') : null].filter(Boolean).join(' → ');
    return `In ${wf.name}: ${chain}.`;
  }
  // Not in any template: pick a node that gives what it takes, and one that takes what it gives
  const takes = new Set((def.inputs?.[0]?.accepts ?? def.accepts ?? []).flatMap((k) => (k === 'area' ? ['place', 'vector'] : k === 'outline' ? ['vector'] : [k])));
  const gives = new Set(def.produces ?? []);
  const entries = Object.entries(NODE_TYPES).filter(([t]) => t !== type);
  const from = entries.find(([, d]) => d.produces?.some((k) => takes.has(k)))?.[1];
  const takesWhatItGives = ([, d]) => (d.inputs?.[0]?.accepts ?? d.accepts ?? []).some((k) => gives.has(k));
  // Combine Layers is the usual way to show a result, so it's the next step when it fits
  const to = [NODE_TYPES.CompositeNode, ...entries.filter(takesWhatItGives).map(([, d]) => d)].find((d) =>
    takesWhatItGives([null, d]),
  );
  const chain = [from?.label, `**${def.label}**`, to?.label].filter(Boolean).join(' → ');
  return `${chain}.`;
}

/** The setting names the backend reads, and whether each node type has backend code. */
function backendCheck() {
  if (!fs.existsSync(BACKEND)) return; // inside the Docker build the backend isn't next to us
  const main = fs.readFileSync(path.join(BACKEND, 'main.py'), 'utf8');
  const spatial = fs.readFileSync(path.join(BACKEND, 'spatial', '__init__.py'), 'utf8');
  const handlers = fs.readFileSync(path.join(BACKEND, 'spatial', 'nodes.py'), 'utf8');
  const keysIn = (src) => (src.match(/PARAM_KEYS = \{[\s\S]*?\}/)?.[0].match(/"(\w+)"/g) ?? []).map((k) => k.slice(1, -1));
  const backendKeys = new Set([...keysIn(main), ...keysIn(spatial)]);
  // Combine Factors builds weightA, riskA, rangeA and so on with a loop in spatial/__init__.py
  for (const name of ['weight', 'risk', 'range']) for (const k of 'ABCD') backendKeys.add(name + k);
  const problems = [];
  for (const [type, def] of Object.entries(NODE_TYPES)) {
    if (!def.clientOnly && !main.includes(`"${type}"`) && !handlers.includes(`"${type}"`)) problems.push(`${type} has no backend code`);
    for (const p of def.params) {
      if (!def.clientOnly && !p.browserOnly && !['file', 'folder'].includes(p.type) && !backendKeys.has(p.key)) {
        problems.push(`${type}.${p.key} isn't in the backend's PARAM_KEYS, so the backend ignores it`);
      }
    }
  }
  if (problems.length) throw new Error(`The frontend and backend disagree:\n  ${problems.join('\n  ')}`);
}

function render() {
  const workflows = sampleWorkflows();
  const byCategory = Object.entries(CATEGORIES).map(([key, cat]) => ({
    ...cat,
    nodes: Object.entries(NODE_TYPES).filter(([, d]) => d.category === key),
  }));
  const anchor = (label) => label.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');

  const lines = [
    '# GeoFlow node catalogue',
    '',
    '<!-- Generated by scripts/node-catalogue.mjs from src/nodes/registry.js and spatialNodes.js. Do not edit by hand: run `npm run catalogue`. -->',
    '',
    `Every node in GeoFlow (${Object.keys(NODE_TYPES).length} in all), written from the same definitions the app uses, so it always matches what's in the sidebar.`,
    '',
    '## Data types',
    '',
    'Each connector dot is coloured by the kind of data it takes or gives, and a connection is only allowed when the two sides share a kind.',
    '',
    '| Type | What it is |',
    '|---|---|',
    '| Raster | A grid of values saved as a GeoTIFF: ground height, NDVI, steepness, classes and so on |',
    '| Vector | Points, lines or polygons saved as GeoJSON: outlines, roads, rivers, contour lines |',
    '| Place | A place picked in the Place node. Every result also passes its place along |',
    '| Table | Rows and columns without shapes (a DataFrame), saved as CSV |',
    '| Picture | A finished image (PNG or SVG) that can be shown but not analysed |',
    '',
    'Settings are sent to the backend as form fields named by their **Key**.',
    '',
    '## Contents',
    '',
    ...byCategory.flatMap((cat) => [`- ${cat.label}: ${cat.nodes.map(([, d]) => `[${d.label}](#${anchor(d.label)})`).join(', ')}`]),
    '',
  ];

  for (const cat of byCategory) {
    lines.push(`## ${cat.label}`, '');
    for (const [type, def] of cat.nodes) {
      lines.push(`### ${def.label}`, '', `Type ${code(type)}${def.clientOnly ? ', runs in the browser' : ''}`, '', def.description, '');

      lines.push('**Inputs**', '');
      if (def.hasInput === false) lines.push('- None. This node starts a workflow.');
      else if (def.inputs) for (const i of def.inputs) lines.push(`- ${i.label} (${code(i.id)}): ${kinds(i.accepts)}${i.optional ? ', optional' : ''}`);
      else lines.push(`- ${def.accepts ? kinds(def.accepts) : 'Anything'}`);
      lines.push('', '**Output**', '');
      lines.push(def.hasOutput === false ? '- None. This is where a workflow ends.' : `- ${kinds(def.produces)}`, '');

      if (def.params.length) {
        lines.push('**Settings**', '', '| Setting | Key | Allowed values | Default |', '|---|---|---|---|');
        for (const p of def.params) {
          const notes = [
            p.hint,
            p.hidden ? 'Only shown for some choices of the other settings.' : null,
            p.browserOnly ? "Used by the browser for the JPEG download. The analysis doesn't use it." : null,
          ].filter(Boolean).join(' ');
          const name = typeof p.label === 'function' ? p.label(def.defaults ?? {}) : p.label;
          lines.push(`| ${cell(name)}${notes ? `<br>*${cell(notes)}*` : ''} | ${code(p.key)} | ${cell(allowed(p))} | ${defaultValue(def, p)} |`);
        }
        lines.push('');
      } else lines.push('**Settings**: none.', '');

      lines.push(`**Example**: ${example(type, def, workflows)}`, '');
    }
  }
  return lines.join('\n');
}

backendCheck();
const text = render();
if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (current.replace(/\r\n/g, '\n') !== text) {
    console.error('NODES.md is out of date. Run `npm run catalogue` and commit it.');
    process.exit(1);
  }
  console.log('NODES.md is up to date.');
} else {
  fs.writeFileSync(OUT, text);
  console.log(`Wrote ${path.relative(process.cwd(), OUT)} (${Object.keys(NODE_TYPES).length} nodes).`);
}
