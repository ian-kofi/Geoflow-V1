/**
 * The Data tab: a Data steps node's step list, an editor under the row being edited, and a live
 * look at the data after the selected step. The steps are saved in the node as a JSON list; the
 * preview comes from the backend (POST /data-steps/preview) 400 ms after the last change.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import { DateTimeValue } from './DateWheel.jsx';
import { useEdges, useNodes } from '@xyflow/react';
import { API_URL } from '../config.js';
import { NODE_TYPES } from '../nodes/registry.js';
import { FILTER_OPERATORS } from '../nodes/spatialNodes.js';
import { useWorkflow } from '../workflow/WorkflowContext.jsx';
import {
  CONVERT_TYPES, formulaParts, keepConditions, keepFormula, newStep, parseSteps, pickedFormula, STEP_TYPES, stepWords,
} from '../workflow/dataSteps.js';

const PYTHON_KEY = 'geoflow:show-python';
const LOOKS = [['rows', 'First rows'], ['info', 'Info'], ['missing', 'Missing values'], ['describe', 'Describe']];
const STATS = ['mean', 'median', 'min', 'max', 'sum', 'count', 'std', 'percentile'];
const OPS = ['+', '-', '*', '/'];

/** The Data steps node, the node connected to it and that one's name, for the tab's title and the pane. */
export function useDataInput(nodeId) {
  const nodes = useNodes();
  const edges = useEdges();
  const node = nodes.find((n) => n.id === nodeId) ?? null;
  const edge = node && edges.find((e) => e.target === nodeId);
  const parent = (edge && nodes.find((n) => n.id === edge.source)) || null;
  return { node, parent, parentLabel: parent ? NODE_TYPES[parent.type]?.label ?? 'Data' : null };
}

const show = (v) => (v == null ? '' : typeof v === 'number' ? v.toLocaleString() : String(v));

/** What a step did, from the preview: a value, how many rows are left, or what went wrong. */
function effect(r) {
  if (!r || r.off) return null;
  if (!r.ok) return { text: r.error, error: true };
  if (r.value != null) return { text: `→ ${show(r.value)}` };
  if (r.rowsAfter !== r.rowsBefore) return { text: `→ ${show(r.rowsAfter)} of ${show(r.rowsBefore)} rows` };
  return null;
}

function Pick({ value, options, onChange, label, none = 'Choose' }) {
  return (
    <select className="gf-input gf-select" value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">{none}</option>
      {[...new Set([...options, ...(value ? [value] : [])])].map((c) => <option key={c} value={c}>{c}</option>)}
    </select>
  );
}

function Checks({ options, value, onChange, label }) {
  const on = new Set(value);
  return (
    <div className="gf-step-editor__checks" role="group" aria-label={label}>
      {options.map((c) => (
        <label key={c} className="gf-toggle">
          <input type="checkbox" checked={on.has(c)} onChange={() => onChange(options.filter((o) => (o === c ? !on.has(o) : on.has(o))))} />
          <span className="gf-mono">{c}</span>
        </label>
      ))}
    </div>
  );
}

const Field = ({ label, children }) => (
  <label className="gf-step-editor__field">
    <span>{label}</span>
    {children}
  </label>
);

/** New column and Value: pick from lists or type the formula. Switching to Pick keeps what's typed if it can't be shown. */
function FormulaEditor({ step, columns, names, onChange }) {
  const isColumn = step.type === 'column';
  const blank = isColumn ? { left: '', op: '+', right: '' } : { stat: 'mean', column: '' };
  const start = formulaParts(step.formula);
  const [mode, setMode] = useState(!step.formula || start ? 'pick' : 'type');
  const [picks, setPicks] = useState(start ?? blank);
  const [tooComplex, setTooComplex] = useState(false);
  const complete = isColumn ? (p) => p.left && p.right : (p) => p.column && (p.stat !== 'percentile' || p.p);
  const pick = (patch) => {
    const next = { ...picks, ...patch };
    setPicks(next);
    onChange({ formula: complete(next) ? pickedFormula(next) : '' });
  };
  const choose = (m) => {
    if (m === 'pick' && step.formula && !formulaParts(step.formula)) return setTooComplex(true);
    setTooComplex(false);
    if (m === 'pick') setPicks(formulaParts(step.formula) ?? blank);
    setMode(m);
  };
  const listId = `${step.id}-names`;
  return (
    <>
      <Field label="Name">
        <input className="gf-input" value={step.name ?? ''} onChange={(e) => onChange({ name: e.target.value })} spellCheck={false} />
      </Field>
      <div className="gf-segmented" role="group" aria-label="Pick or type">
        {['pick', 'type'].map((m) => (
          <button key={m} type="button" className={mode === m ? 'is-active' : ''} aria-pressed={mode === m} onClick={() => choose(m)}>
            {m === 'pick' ? 'Pick' : 'Type'}
          </button>
        ))}
      </div>
      {tooComplex && <p className="gf-hint">This formula is too complex for the picker</p>}
      {mode === 'type' ? (
        <input className="gf-input gf-mono" value={step.formula ?? ''} aria-label="Formula" spellCheck={false}
          placeholder={isColumn ? 'height * 2' : 'mean(height)'}
          onChange={(e) => { setTooComplex(false); onChange({ formula: e.target.value }); }} />
      ) : isColumn ? (
        <div className="gf-step-editor__row">
          <Pick value={picks.left} options={columns} onChange={(left) => pick({ left })} label="Left column" />
          <select className="gf-input gf-select" value={picks.op} onChange={(e) => pick({ op: e.target.value })} aria-label="Operation">
            {OPS.map((o) => <option key={o}>{o}</option>)}
          </select>
          <input className="gf-input" list={listId} value={picks.right} onChange={(e) => pick({ right: e.target.value })} aria-label="Right side" placeholder="Column or number" />
          <datalist id={listId}>{[...columns, ...names].map((c) => <option key={c} value={c} />)}</datalist>
        </div>
      ) : (
        <div className="gf-step-editor__row">
          <Pick value={picks.stat} options={STATS} onChange={(stat) => pick({ stat })} label="Statistic" none="Statistic" />
          <Pick value={picks.column} options={columns} onChange={(column) => pick({ column })} label="Column" none="Column" />
          {picks.stat === 'percentile' && (
            <input className="gf-input" type="number" min={0} max={100} value={picks.p ?? ''} onChange={(e) => pick({ p: e.target.value })} aria-label="Percentile" placeholder="0 to 100" />
          )}
        </div>
      )}
    </>
  );
}

/** Keep rows: the Filter node's rows, turned into the formula. */
function KeepEditor({ step, columns, names, dates = [], onChange }) {
  const start = keepConditions(step.formula);
  const [rows, setRows] = useState(start?.conditions.length ? start.conditions : [{ column: '', op: '>', value: '' }]);
  const [match, setMatch] = useState(start?.match ?? 'all');
  if (!start && !rows.some((r) => r.column) && step.formula) {
    return (
      <>
        <p className="gf-hint">This formula can't be shown as rows, so it stays as text.</p>
        <input className="gf-input gf-mono" value={step.formula} aria-label="Formula" onChange={(e) => onChange({ formula: e.target.value })} spellCheck={false} />
      </>
    );
  }
  const save = (next, m = match) => {
    setRows(next);
    setMatch(m);
    onChange({ formula: keepFormula(next, m, [...names, ...columns]) });
  };
  const update = (i, patch) => save(rows.map((r, j) => (j === i ? { ...r, ...('value' in patch || 'column' in patch ? { quoted: undefined } : {}), ...patch } : r)));
  return (
    <div className="gf-conditions">
      {rows.map((row, i) => (
        <Fragment key={i}>
        <div className="gf-conditions__row">
          <Pick value={row.column} options={columns} onChange={(column) => update(i, { column })} label={`Condition ${i + 1} column`} none="Column" />
          <select className="gf-input gf-select" value={row.op} onChange={(e) => update(i, { op: e.target.value })} aria-label={`Condition ${i + 1} comparison`}>
            {FILTER_OPERATORS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
          {['empty', 'notempty'].includes(row.op) ? (
            <span />
          ) : (
            <input className="gf-input" list={`${step.id}-names`} value={row.value ?? ''} onChange={(e) => update(i, { value: e.target.value })} placeholder="Value" aria-label={`Condition ${i + 1} value`} />
          )}
          <button type="button" className="gf-icon-btn gf-icon-btn--small" onClick={() => save(rows.filter((_, j) => j !== i))} disabled={rows.length === 1} aria-label={`Remove condition ${i + 1}`} title="Remove">×</button>
        </div>
        {dates.includes(row.column) && !['empty', 'notempty', 'contains'].includes(row.op) && (
          <DateTimeValue id={`${step.id}-date-${i}`} value={row.value} onChange={(value) => update(i, { value, quoted: true })} label={`Condition ${i + 1} date`} />
        )}
        </Fragment>
      ))}
      <datalist id={`${step.id}-names`}>{names.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="gf-step-editor__row">
        <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => save([...rows, { column: '', op: '>', value: '' }])}>+ Add condition</button>
        {rows.length > 1 && (
          <select className="gf-input gf-select" value={match} onChange={(e) => save(rows, e.target.value)} aria-label="Match">
            <option value="all">All must match</option>
            <option value="any">Any can match</option>
          </select>
        )}
      </div>
    </div>
  );
}

const DATE_SOURCES = [['auto', 'Work it out'], ['ms', 'Milliseconds since 1970 (like USGS time)'], ['s', 'Seconds since 1970'], ['pattern', 'Text in a pattern']];
const DATE_FORMATS = [
  ['', '2025-12-05 16:30:00 (standard)'],
  ['%Y-%m-%d', '2025-12-05'],
  ['%d/%m/%Y', '05/12/2025'],
  ['%m/%d/%Y', '12/05/2025'],
  ['%d %b %Y', '05 Dec 2025'],
  ['%d %B %Y', '05 December 2025'],
  ['%Y-%m-%d %H:%M', '2025-12-05 16:30'],
  ['%d %b %Y, %H:%M:%S', '05 Dec 2025, 16:30:00'],
  ['%H:%M', '16:30'],
  ['%A', 'Friday'],
  ['custom', 'My own pattern'],
];
const PATTERN_HINT = 'Patterns use %Y year, %m month, %d day, %b month name, %H hour, %M minute and %S second.';

/** Change type: a column to another type; dates can be read from numbers or text and written out in a pattern. */
function ConvertEditor({ step, columns, onChange }) {
  const source = ['auto', 'ms', 's'].includes(step.from ?? 'auto') ? (step.from ?? 'auto') : 'pattern';
  const known = DATE_FORMATS.some(([f]) => f === (step.format ?? '') && f !== 'custom');
  const format = known ? (step.format ?? '') : 'custom';
  return (
    <>
      <div className="gf-step-editor__row">
        <Pick value={step.column} options={columns} onChange={(column) => onChange({ column })} label="Column" none="Column" />
        <select className="gf-input gf-select" value={step.to ?? 'date'} onChange={(e) => onChange({ to: e.target.value })} aria-label="Change to">
          {CONVERT_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <input className="gf-input" value={step.name ?? ''} onChange={(e) => onChange({ name: e.target.value })} aria-label="Save as" placeholder="New column (optional)" />
      </div>
      {step.to === 'date' && (
        <>
          <Field label="Read it as">
            <select className="gf-input gf-select" value={source} onChange={(e) => onChange({ from: e.target.value === 'pattern' ? '%d/%m/%Y' : e.target.value })}>
              {DATE_SOURCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          {source === 'pattern' && (
            <Field label="Pattern of the text">
              <input className="gf-input gf-mono" value={step.from} onChange={(e) => onChange({ from: e.target.value })} spellCheck={false} />
            </Field>
          )}
          <Field label="Show it as">
            <select className="gf-input gf-select" value={format} onChange={(e) => onChange({ format: e.target.value === 'custom' ? '%d %b %Y' : e.target.value })}>
              {DATE_FORMATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          {format === 'custom' && (
            <Field label="My pattern">
              <input className="gf-input gf-mono" value={step.format} onChange={(e) => onChange({ format: e.target.value })} spellCheck={false} />
            </Field>
          )}
          {(source === 'pattern' || format === 'custom') && <p className="gf-hint">{PATTERN_HINT}</p>}
          <p className="gf-hint">It stays a date, so Keep rows and Filter can compare it, like time &gt; 2026-12-01 (a date with no time means the whole day). The pattern is only how it&apos;s shown.</p>
        </>
      )}
      {step.to === 'number' && (
        <Field label="Decimal places">
          <input className="gf-input" type="number" min="0" max="10" value={step.decimals ?? ''} placeholder="Keep all" onChange={(e) => onChange({ decimals: e.target.value })} />
        </Field>
      )}
    </>
  );
}

function StepEditor({ step, columns, names, dates, onChange }) {
  const p = { step, columns, names, dates, onChange };
  switch (step.type) {
    case 'column':
    case 'value':
      return <FormulaEditor {...p} />;
    case 'keep':
      return <KeepEditor {...p} />;
    case 'missing':
      return (
        <>
          <Checks label="Columns (none means all)" options={columns} value={step.columns ?? []} onChange={(c) => onChange({ columns: c })} />
          <div className="gf-step-editor__row">
            <select className="gf-input gf-select" value={step.action} onChange={(e) => onChange({ action: e.target.value })} aria-label="What to do">
              <option value="drop">Drop the rows</option>
              <option value="fill">Fill with</option>
            </select>
            {step.action === 'fill' && (
              <>
                <input className="gf-input" list={`${step.id}-fill`} value={step.fill ?? ''} onChange={(e) => onChange({ fill: e.target.value })} aria-label="Fill with" />
                <datalist id={`${step.id}-fill`}><option value="mean" /><option value="median" /></datalist>
              </>
            )}
          </div>
        </>
      );
    case 'columns':
      return (
        <>
          <Checks label="Remove" options={columns} value={step.remove ?? []} onChange={(c) => onChange({ remove: c })} />
          {columns.map((c) => (
            <Field key={c} label={`Rename ${c}`}>
              <input className="gf-input" value={step.rename?.[c] ?? ''} placeholder={c}
                onChange={(e) => {
                  const { [c]: _gone, ...rest } = step.rename ?? {};
                  onChange({ rename: e.target.value ? { ...rest, [c]: e.target.value } : rest });
                }} />
            </Field>
          ))}
        </>
      );
    case 'group':
      return (
        <>
          <Checks label="Group by" options={columns} value={step.by ?? []} onChange={(by) => onChange({ by })} />
          <div className="gf-step-editor__row">
            <Pick value={step.stat} options={STATS.filter((s) => s !== 'percentile')} onChange={(stat) => onChange({ stat })} label="Statistic" />
            <Pick value={step.column} options={columns} onChange={(column) => onChange({ column })} label="Column" none="Column" />
            <input className="gf-input" value={step.name ?? ''} onChange={(e) => onChange({ name: e.target.value })} aria-label="Name" placeholder="Name (optional)" />
          </div>
        </>
      );
    case 'convert':
      return <ConvertEditor {...p} />;
    case 'sort':
      return (
        <div className="gf-step-editor__row">
          <Pick value={step.column} options={columns} onChange={(column) => onChange({ column })} label="Column" none="Column" />
          <label className="gf-toggle">
            <input type="checkbox" checked={Boolean(step.descending)} onChange={(e) => onChange({ descending: e.target.checked })} />
            Largest first
          </label>
        </div>
      );
    default:
      return null;
  }
}

function Table({ rows }) {
  if (!rows?.length) return <p className="gf-hint">No rows to show.</p>;
  const cols = Object.keys(rows[0]);
  return (
    <div className="gf-datatable-wrap">
      <table className="gf-datatable gf-mono">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c}>{show(r[c])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export default function DataStepsPane({ nodeId }) {
  const { node, parent } = useDataInput(nodeId);
  const { updateParam, runNode, running } = useWorkflow();
  const [selected, setSelected] = useState(null);   // the step the preview shows the data after
  const [editing, setEditing] = useState(null);
  const [menu, setMenu] = useState(false);
  const [look, setLook] = useState('rows');
  const [python, setPython] = useState(() => {
    try { return localStorage.getItem(PYTHON_KEY) === '1'; } catch { return false; }
  });
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState('');
  // The steps as last run: an edit only reaches the preview when its step, or all of them, is run
  const [ran, setRan] = useState({ list: parseSteps(node?.data.steps), n: 0 });
  const runSteps = () => setRan((r) => ({ list: parseSteps(node?.data.steps), n: r.n + 1 }));
  /** Runs one step as it is now; the other steps stay as they were last run (removed ones go). */
  const runStep = (id) => {
    setRan((r) => ({
      list: steps.filter((s) => s.id === id || r.list.some((x) => x.id === s.id)).map((s) => (s.id === id ? s : r.list.find((x) => x.id === s.id))),
      n: r.n + 1,
    }));
    setSelected(id);
  };
  useEffect(() => {
    setPreview(null); // never show another node's preview
    runSteps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId]);

  const steps = useMemo(() => parseSteps(node?.data.steps), [node?.data.steps]);
  const ranSteps = ran.list;
  const isNew = (s) => JSON.stringify(s) !== JSON.stringify(ranSteps.find((x) => x.id === s.id));
  const changed = steps.length !== ranSteps.length || steps.some(isNew);
  const save = (next) => updateParam(nodeId, 'steps', next.length ? JSON.stringify(next) : '');
  const patch = (id, change) => save(steps.map((s) => (s.id === id ? { ...s, ...change } : s)));
  const move = (i, by) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    save(next);
  };

  const parentResult = parent?.data.result ?? null;
  const upto = ranSteps.findIndex((s) => s.id === selected);
  const body = useMemo(
    () => ({ parent: parentResult, steps: ranSteps, values: parentResult?.values ?? {}, upto: upto >= 0 ? upto : null, look, n: ran.n }),
    [parentResult, ranSteps, upto, look, ran.n],
  );

  // Ask for the preview of the steps as last run, dropping the request before it
  useEffect(() => {
    if (!parentResult) return undefined;
    const ctl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`${API_URL}/data-steps/preview`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.detail || 'The preview failed.');
        setPreview(json);
        setProblem('');
      } catch (e) {
        if (e.name !== 'AbortError') setProblem(e.message || 'The preview failed.');
      }
    })();
    return () => ctl.abort();
  }, [body, parentResult]);

  const togglePython = (on) => {
    setPython(on);
    try { localStorage.setItem(PYTHON_KEY, on ? '1' : '0'); } catch { /* it just won't be remembered */ }
  };

  if (!node) {
    return <p className="gf-console__empty">Add a Data steps node, from the palette or by right-clicking the canvas, to calculate and clean data here.</p>;
  }
  if (!parentResult) {
    return (
      <div className="gf-console__empty">
        <p>{parent ? 'Run the step before this first, to see its data.' : 'Connect a table or vector data to this node, to see its data.'}</p>
        {parent && <button type="button" className="gf-btn gf-btn--small" disabled={running} onClick={() => runNode(parent.id)}>Run it</button>}
      </div>
    );
  }

  const names = Object.keys(preview?.values ?? parentResult.values ?? {});
  const add = (type) => {
    const step = newStep(type);
    save([...steps, step]);
    setSelected(step.id);
    setEditing(step.id);
    setMenu(false);
  };
  const shown = preview?.look && look !== 'rows' ? preview.look : preview?.rows;

  return (
    <div className="gf-datasteps">
      <div className="gf-datasteps__steps">
        <div className="gf-datasteps__head">
          <div className="gf-datasteps__add">
            <button type="button" className="gf-btn gf-btn--small" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>+ Add step</button>
            {menu && (
              <div className="gf-datasteps__menu" role="menu">
                {STEP_TYPES.map(([t, label]) => <button key={t} type="button" role="menuitem" onClick={() => add(t)}>{label}</button>)}
              </div>
            )}
          </div>
          <button type="button" className={`gf-btn gf-btn--small ${changed ? 'gf-btn--primary' : ''}`} onClick={runSteps} title={changed ? 'Steps changed since the last run' : 'Run the steps again'}>
            Run all steps
          </button>
          <label className="gf-toggle">
            <input type="checkbox" checked={python} onChange={(e) => togglePython(e.target.checked)} />
            Python
          </label>
        </div>
        {steps.length === 0 && <p className="gf-hint">No steps yet. Add one to start.</p>}
        {changed && steps.length > 0 && <p className="gf-hint">Steps changed. Run a step on its own, or press Run all steps.</p>}
        <ol className="gf-steps">
          {steps.map((s, i) => {
            const r = preview?.steps?.find((x) => x.id === s.id);
            const fresh = isNew(s);
            const fx = fresh ? null : effect(r);
            return (
              <li key={s.id} className={`gf-step ${selected === s.id ? 'is-selected' : ''} ${s.off ? 'is-off' : ''}`}>
                <div className="gf-step__bar">
                  <button type="button" className="gf-step__main" aria-current={selected === s.id} onClick={() => { setSelected(s.id); setEditing(editing === s.id ? null : s.id); }}>
                    <span className="gf-step__n">{i + 1}</span>
                    <span className="gf-step__words">{stepWords(s)}</span>
                    {fx && <span className={`gf-step__fx ${fx.error ? 'is-error' : ''}`}>{fx.text}</span>}
                    {fresh && <span className="gf-step__fx">Not run yet</span>}
                  </button>
                  <button type="button" className={`gf-btn gf-btn--small ${fresh ? 'gf-btn--primary' : 'gf-btn--ghost'}`} onClick={() => runStep(s.id)} aria-label={`Run step ${i + 1}`} title="Run this step">Run</button>
                  <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" aria-pressed={Boolean(s.off)} onClick={() => patch(s.id, { off: !s.off })}>{s.off ? 'Turn on' : 'Turn off'}</button>
                  <button type="button" className="gf-icon-btn gf-icon-btn--small" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move step ${i + 1} up`} title="Move up">↑</button>
                  <button type="button" className="gf-icon-btn gf-icon-btn--small" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label={`Move step ${i + 1} down`} title="Move down">↓</button>
                  <button type="button" className="gf-icon-btn gf-icon-btn--small" onClick={() => save(steps.filter((x) => x.id !== s.id))} aria-label={`Remove step ${i + 1}`} title="Remove">×</button>
                </div>
                {python && r?.code && <pre className="gf-step__code gf-mono">{r.code}</pre>}
                {editing === s.id && (
                  <div className="gf-step-editor">
                    <StepEditor step={s} columns={r?.columnsBefore ?? preview?.columns ?? parentResult.columns ?? []} names={r?.valuesBefore ?? names} dates={Object.keys(preview?.dateFormats ?? parentResult.dateFormats ?? {})} onChange={(change) => patch(s.id, change)} />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      <div className="gf-datasteps__look">
        <div className="gf-segmented" role="group" aria-label="Look at the data">
          {LOOKS.map(([k, label]) => (
            <button key={k} type="button" className={look === k ? 'is-active' : ''} aria-pressed={look === k} onClick={() => setLook(k)}>{label}</button>
          ))}
        </div>
        {problem && <p className="gf-hint gf-hint--error">{problem}</p>}
        {preview && <Table rows={shown} />}
        {preview && look === 'rows' && <p className="gf-hint">Showing {show(Math.min(20, preview.rowCount))} of {show(preview.rowCount)} rows</p>}
      </div>
    </div>
  );
}
