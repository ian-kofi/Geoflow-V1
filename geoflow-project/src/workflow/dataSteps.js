/**
 * The Data steps node's logic in the browser: reading the saved steps, describing them in words,
 * and turning the pickers into the formula text the backend runs (and back). Plain JS, so Node can test it.
 * The formula rules are in geoflow-backend/spatial/.
 */

export const STEP_TYPES = [
  ['column', 'New column'],
  ['value', 'Value'],
  ['keep', 'Keep rows'],
  ['missing', 'Missing values'],
  ['columns', 'Rename or remove columns'],
  ['group', 'Summarise by group'],
  ['sort', 'Sort'],
  ['convert', 'Change type'],
];

export const CONVERT_TYPES = [['date', 'Date and time'], ['number', 'Number'], ['integer', 'Whole number'], ['text', 'Text'], ['boolean', 'True or false']];

/** The saved steps (a JSON list). Entries that aren't steps are dropped; never throws. */
export function parseSteps(text) {
  try {
    const list = text ? JSON.parse(text) : [];
    return Array.isArray(list)
      ? list.filter((s) => s && typeof s === 'object' && STEP_TYPES.some(([t]) => t === s.type))
      : [];
  } catch {
    return [];
  }
}

const EMPTY = {
  column: { name: '', formula: '' },
  value: { name: '', formula: '' },
  keep: { formula: '' },
  missing: { columns: [], action: 'drop', fill: '0' },
  columns: { remove: [], rename: {} },
  group: { by: [], stat: 'mean', column: '', name: '' },
  sort: { column: '', descending: false },
  convert: { column: '', to: 'date', from: 'auto', format: '', decimals: '', name: '' },
};

export function newStep(type) {
  const id = `s_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return { id, type, ...structuredClone(EMPTY[type]) };
}

const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);

/** One step in plain words. */
export function stepWords(s) {
  switch (s.type) {
    case 'column':
      return `New column ${s.name || '?'} = ${s.formula || '?'}`;
    case 'value':
      return `Value ${s.name || '?'} = ${s.formula || '?'}`;
    case 'keep':
      return `Keep rows ${s.formula || '?'}`;
    case 'missing': {
      const cols = list(s.columns).join(', ') || 'all columns';
      if (s.action !== 'fill') return `Drop rows with empty ${cols}`;
      const fill = s.fill === 'mean' || s.fill === 'median' ? `the ${s.fill}` : (s.fill ?? '0');
      return `Fill empty ${cols} with ${fill}`;
    }
    case 'columns': {
      const parts = [];
      if (list(s.remove).length) parts.push(`Remove ${list(s.remove).join(', ')}`);
      const ren = Object.entries(s.rename || {}).map(([a, b]) => `${a} to ${b}`);
      if (ren.length) parts.push(`Rename ${ren.join(', ')}`);
      return parts.join('; ') || 'Rename or remove columns';
    }
    case 'group':
      return `Summarise ${s.stat || '?'} of ${s.column || '?'} by ${list(s.by).join(', ') || '?'}`;
    case 'convert': {
      const to = CONVERT_TYPES.find(([t]) => t === s.to)?.[1].toLowerCase() ?? '?';
      const shown = s.to === 'date' && s.format ? `, shown as ${s.format}` : '';
      return `Change ${s.column || '?'} to ${to}${shown}${s.name ? ` in ${s.name}` : ''}`;
    }
    case 'sort':
      return `Sort by ${s.column || '?'}, ${s.descending ? 'largest' : 'smallest'} first`;
    default:
      return '';
  }
}

// Column names that aren't plain identifiers need backticks in a formula.
const IDENT = /^[A-Za-z_]\w*$/;
const wrap = (c) => (!c ? '' : IDENT.test(c) || /^-?\d+(\.\d+)?$/.test(c) ? c : `\`${c}\``);
const TOKEN = '`[^`]+`|[A-Za-z_]\\w*|-?\\d+(?:\\.\\d+)?';
const unwrap = (t) => t.replace(/^`|`$/g, '');
const STATS = 'mean|median|min|max|sum|count|std';

/** {left, op, right} (New column) or {stat, column, p?} (Value) to formula text. */
export function pickedFormula(p) {
  if (p.stat) {
    const c = wrap(p.column || '');
    return p.stat === 'percentile' ? `percentile(${c}, ${p.p ?? ''})` : `${p.stat}(${c})`;
  }
  return `${wrap(p.left || '')} ${p.op} ${wrap(p.right || '')}`;
}

/** Formula text back to picker parts, or null when the pickers can't show it (it stays typed). */
export function formulaParts(formula) {
  const f = String(formula ?? '').trim();
  let m = f.match(new RegExp(`^(${TOKEN})\\s*([+\\-*/])\\s*(${TOKEN})$`));
  if (m) return { left: unwrap(m[1]), op: m[2], right: unwrap(m[3]) };
  m = f.match(new RegExp(`^(${STATS})\\(\\s*(${TOKEN})\\s*\\)$`));
  if (m) return { stat: m[1], column: unwrap(m[2]) };
  m = f.match(new RegExp(`^percentile\\(\\s*(${TOKEN})\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*\\)$`));
  if (m) return { stat: 'percentile', column: unwrap(m[1]), p: m[2] };
  return null;
}

const NUMBER = /^-?\d+(\.\d+)?$/;
const quote = (t) => (t.includes("'") ? `"${t}"` : `'${t}'`);

function clauseText(c, names) {
  const col = wrap(c.column);
  const v = String(c.value ?? '');
  if (c.op === 'empty') return `isempty(${col})`;
  if (c.op === 'notempty') return `not isempty(${col})`;
  if (v === '') return ''; // no value yet
  if (c.op === 'contains') return `contains(${col}, ${quote(v)})`;
  const op = c.op === '=' ? '==' : c.op;
  // Value and column names stay bare; so do numbers, unless they were typed as quoted text (a zip code)
  const bare = names.includes(v) || (NUMBER.test(v) && !c.quoted);
  return `${col} ${op} ${bare ? v : quote(v)}`;
}

/** Filter-style conditions [{column, op, value}] to a formula. `names` are value and column names that stay unquoted. */
export function keepFormula(conditions, match, names = []) {
  return conditions
    .filter((c) => c.column)
    .map((c) => clauseText(c, names))
    .filter(Boolean)
    .join(match === 'any' ? ' or ' : ' and ');
}

/** A keep formula back to {conditions, match}, or null if it isn't one the rows can show. */
export function keepConditions(formula) {
  const f = String(formula ?? '').trim();
  if (!f) return { conditions: [], match: 'all' };
  const quoted = [];
  const masked = f.replace(/'[^']*'|"[^"]*"/g, (q) => `\u0000${quoted.push(q) - 1}\u0000`);
  const joins = new Set([...masked.matchAll(/\s(and|or)\s/g)].map((x) => x[1]));
  if (joins.size > 1) return null;
  const text = (t) => t.replace(/\u0000(\d+)\u0000/g, (_, i) => quoted[i]);
  const val = (t) => {
    const q = text(t);
    return /^(['"]).*\1$/.test(q) ? { value: q.slice(1, -1), quoted: true } : { value: q };
  };
  const conditions = [];
  for (const part of masked.split(/\s+(?:and|or)\s+/)) {
    const p = part.trim();
    let m;
    if ((m = p.match(new RegExp(`^not isempty\\((${TOKEN})\\)$`)))) conditions.push({ column: unwrap(m[1]), op: 'notempty', value: '' });
    else if ((m = p.match(new RegExp(`^isempty\\((${TOKEN})\\)$`)))) conditions.push({ column: unwrap(m[1]), op: 'empty', value: '' });
    else if ((m = p.match(new RegExp(`^contains\\((${TOKEN}),\\s*(\\u0000\\d+\\u0000)\\)$`)))) conditions.push({ column: unwrap(m[1]), op: 'contains', value: val(m[2]).value });
    else if ((m = p.match(new RegExp(`^(${TOKEN})\\s*(==|!=|>=|<=|>|<)\\s*(\\u0000\\d+\\u0000|${TOKEN})$`)))) {
      conditions.push({ column: unwrap(m[1]), op: m[2] === '==' ? '=' : m[2], ...val(m[3]) });
    } else return null;
  }
  return { conditions, match: joins.has('or') ? 'any' : 'all' };
}

/** The names of the values the steps made, from the run's results. */
export function valueNames(results) {
  return [...new Set((results || []).flatMap((r) => Object.keys(r?.values || {})))].sort();
}

/** Replaces {name} with that value (2 decimals, no trailing zeros); unknown names stay as written. Same as the backend's fill_values. */
export function fillValues(text, values) {
  return String(text).replace(/\{(\w+)\}/g, (all, name) => {
    const v = values?.[name];
    return v == null ? all : String(Number(Number(v).toFixed(2)));
  });
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * A date as saved in a file ("2025-12-05T16:00:00", taken as UTC like the backend does) written
 * in a Python strftime pattern, like '%d %b %Y'. Text that isn't a date comes back as it was.
 */
export function formatDate(value, pattern) {
  const text = String(value);
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(' ', 'T')}Z`);
  if (!pattern || Number.isNaN(d.getTime())) return text;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const h = d.getUTCHours();
  const codes = {
    Y: d.getUTCFullYear(), y: pad(d.getUTCFullYear() % 100), m: pad(d.getUTCMonth() + 1), d: pad(d.getUTCDate()),
    H: pad(h), I: pad(h % 12 || 12), p: h < 12 ? 'AM' : 'PM', M: pad(d.getUTCMinutes()), S: pad(d.getUTCSeconds()),
    b: MONTHS[d.getUTCMonth()].slice(0, 3), B: MONTHS[d.getUTCMonth()], a: DAYS[d.getUTCDay()].slice(0, 3), A: DAYS[d.getUTCDay()],
    '%': '%',
  };
  return pattern.replace(/%([YymdHIpMSbBaA%])/g, (_, c) => String(codes[c]));
}
