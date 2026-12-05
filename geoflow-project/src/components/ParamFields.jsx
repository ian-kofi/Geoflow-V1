/**
 * The settings controls for a node, built from its `params` list in the registry. Each
 * setting's `type` picks the control: text, number, date, select, segmented (a row of buttons),
 * slider, toggle, file, folder, colormap, compass, elevation or place.
 *
 * Used both on the node itself (compact, without hints) and in the Inspector.
 */
import DateWheel, { DateTimeValue } from './DateWheel.jsx';
import { Fragment, useEffect, useRef } from 'react';
import { useEdges, useNodes, useReactFlow } from '@xyflow/react';
import { layerStack, NODE_TYPES } from '../nodes/registry.js';
import { producedKinds } from '../workflow/inputs.js';
import { API_URL } from '../config.js';
import Icon from './Icon.jsx';
import PlaceField from './PlaceField.jsx';
import { CompassDial, ElevationDial } from './AngleDials.jsx';
import ColormapPicker from './ColormapPicker.jsx';
import { describeFiles } from '../workflow/fileStore.js';
import { useWorkflow } from '../workflow/WorkflowContext.jsx';
import { useUi } from '../uiContext.js';
import { parseSteps, stepWords, valueNames } from '../workflow/dataSteps.js';
import { chosenColumns, conditionText, filterConditions, FILTER_OPERATORS } from '../nodes/spatialNodes.js';

/** A file size written for people, like 512 B, 40 KB or 2.5 MB. */
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

/**
 * A button to choose a folder (type 'folder') or files (type 'file'). The files themselves are
 * kept in fileStore, and the node only stores a short description of them.
 */
function FileField({ nodeId, param, value, serverFile }) {
  const { setFiles } = useWorkflow();
  const { updateNodeData, getNode } = useReactFlow();
  const inputRef = useRef(null);
  const folder = param.type === 'folder';

  // With no file in the browser (after a reload or an import), the backend uses the copy it kept
  // from an earlier run. Ask once for its name, so the node can say which file it really uses.
  useEffect(() => {
    if (folder || value?.count || serverFile !== undefined) return;
    // The server files uploads by node id with the type taken off the front, so it needs the type
    const nodeType = getNode(nodeId)?.type ?? '';
    fetch(`${API_URL}/saved-upload?nodeId=${encodeURIComponent(nodeId)}&nodeType=${encodeURIComponent(nodeType)}`)
      .then((res) => (res.ok ? res.json() : { files: [] }))
      .then((body) => updateNodeData(nodeId, { serverFile: body.files?.[0] ?? null }))
      .catch(() => {});
  }, [folder, value?.count, serverFile, nodeId, updateNodeData, getNode]);
  const pickerProps = folder ? { webkitdirectory: '', directory: '' } : { accept: param.accept };
  const label = folder
    ? value?.count ? 'Change folder' : 'Upload folder (optional)'
    : value?.count ? 'Choose a different file' : 'Choose file…';
  return (
    <div className="gf-folder">
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        {...pickerProps}
        onChange={(e) => {
          const files = [...e.target.files];
          if (files.length) {
            setFiles(nodeId, param.key, files, describeFiles(files));
            updateNodeData(nodeId, { serverFile: null });   // the new file replaces the kept copy
          }
          e.target.value = '';
        }}
      />
      <button type="button" className="gf-btn gf-btn--ghost gf-btn--block nodrag" onClick={() => inputRef.current?.click()}>
        <Icon name={folder ? 'folder' : 'upload'} size={16} />
        {label}
      </button>
      {!value?.count && serverFile && (
        <p className="gf-hint">
          Using <span className="gf-mono">{serverFile}</span>, kept on the server from an earlier run. Choose a file to
          replace it.
        </p>
      )}
      {value?.count > 0 && (
        <div className="gf-folder__meta">
          <span className="gf-mono">{value.root}</span>
          <span>
            {value.count > 1 ? `${value.count} files · ` : ''}
            {formatBytes(value.bytes)}
          </span>
        </div>
      )}
    </div>
  );
}

const resolve = (v, data) => (typeof v === 'function' ? v(data) : v);

/**
 * A column picker (a Dataset's columns to keep, an Interactive Map's tooltip columns): a tick box
 * for every column, all ticked by default. The names come from the node's last run. The
 * value is '' (every column) or a JSON list of the ticked ones, in the file's order.
 */
function ColumnsField({ id, nodeId, value, own, onChange }) {
  const columns = useColumns(nodeId, own);
  if (!columns?.length) return <p className="gf-hint">Connect data and run it, to list its columns.</p>;
  // An empty value means every column; '[]' means none are ticked
  const ticked = new Set(chosenColumns(value) ?? columns);
  const all = columns.every((c) => ticked.has(c));
  const toggle = (name) => {
    const next = columns.filter((c) => (c === name ? !ticked.has(c) : ticked.has(c)));
    onChange(next.length === columns.length ? '' : JSON.stringify(next));
  };
  return (
    <div id={id} className="gf-columns nodrag nowheel" role="group">
      <label className="gf-toggle">
        <input
          type="checkbox"
          checked={all}
          ref={(el) => el && (el.indeterminate = !all && ticked.size > 0)}
          onChange={() => onChange(all ? '[]' : '')}
        />
        All columns
      </label>
      {columns.map((c) => (
        <label key={c} className="gf-toggle">
          <input type="checkbox" checked={ticked.has(c)} onChange={() => toggle(c)} />
          <span className="gf-mono">{c}</span>
        </label>
      ))}
    </div>
  );
}

// Default order of layers, bottom to top, matching the backend: photos, analysis pictures,
// features, the outline
function layerRank(node) {
  if (node.type === 'BoundaryNode') return 3;
  const kinds = producedKinds(NODE_TYPES[node.type], node.data.result);
  return kinds.includes('image') && !kinds.includes('raster') ? 0 : kinds.includes('raster') ? 1 : 2;
}

/**
 * Combine Layers' layer stack: every connected input as a row, top of the list drawn on top,
 * each with show or hide, blend, opacity and buttons to move it. Inputs not placed yet (new
 * connections) go on top. The value is a JSON list of {id, visible, opacity, blend}, top first.
 */
function LayerStackField({ id, nodeId, value, featureOpacity, compact, onChange }) {
  const edges = useEdges();
  const nodes = useNodes();
  const inputs = edges
    .filter((e) => e.target === nodeId)
    .map((e, n) => ({ node: nodes.find((x) => x.id === e.source), n }))
    .filter((i) => i.node);
  if (!inputs.length) return <p className="gf-hint">Connect layers to arrange them here.</p>;
  const saved = layerStack(value);
  const placed = saved.filter((s) => inputs.some((i) => i.node.id === s.id));
  const fresh = inputs
    .filter((i) => !saved.some((s) => s.id === i.node.id))
    .sort((a, b) => layerRank(b.node) - layerRank(a.node) || b.n - a.n)
    .map(({ node }) => ({ id: node.id, visible: true, opacity: layerRank(node) === 2 ? featureOpacity : 1, blend: 'normal' }));
  const rows = [...fresh, ...placed];
  const save = (next) => onChange(JSON.stringify(next.map(({ id: i, visible, opacity, blend }) => ({ id: i, visible, opacity, blend }))));
  const update = (i, patch) => save(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i, step) => {
    const next = [...rows];
    [next[i], next[i + step]] = [next[i + step], next[i]];
    save(next);
  };
  return (
    <ol id={id} className={`gf-stack nodrag nowheel ${compact ? 'gf-stack--compact' : ''}`}>
      {rows.map((row, i) => {
        const node = nodes.find((x) => x.id === row.id);
        const def = NODE_TYPES[node.type];
        return (
          <li key={row.id} className={row.visible === false ? 'is-hidden' : ''}>
            <label className="gf-stack__name" title={`${def.label} · ${def.summary?.(node.data) ?? ''}`}>
              <input type="checkbox" checked={row.visible !== false} onChange={(e) => update(i, { visible: e.target.checked })} />
              <span>{def.label}</span>
            </label>
            {/* On the node there's no room for the blend menu: it's in the panel's Settings window */}
            {!compact && (
              <select className="gf-input gf-select" value={row.blend ?? 'normal'} onChange={(e) => update(i, { blend: e.target.value })} aria-label={`${def.label} blend`}>
                <option value="normal">Normal</option>
                <option value="multiply">Multiply</option>
              </select>
            )}
            <input
              className="gf-input gf-mono"
              type="number"
              min={0}
              max={100}
              step={5}
              value={Math.round((row.opacity ?? 1) * 100)}
              onChange={(e) => update(i, { opacity: Math.max(0, Math.min(100, Number(e.target.value) || 0)) / 100 })}
              aria-label={`${def.label} opacity in percent`}
            />
            <span className="gf-stack__unit">%</span>
            <button type="button" className="gf-icon-btn gf-icon-btn--small" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${def.label} up`} title="Move up">
              ↑
            </button>
            <button type="button" className="gf-icon-btn gf-icon-btn--small" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${def.label} down`} title="Move down">
              ↓
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The columns a node can pick from: its own last run's list if it has one, otherwise those of
 * what's connected to it, so pickers work before the node first runs. Tables and vector data
 * list their columns; rasters their bands, which chart as columns.
 */
function useColumns(nodeId, own, input) {
  const edges = useEdges();
  const nodes = useNodes();
  if (own?.length) return own;
  const fromInputs = edges.filter((e) => e.target === nodeId && (!input || e.targetHandle === input)).flatMap((e) => {
    const r = nodes.find((n) => n.id === e.source)?.data.result;
    return r?.columns ?? r?.bands ?? [];
  });
  return [...new Set(fromInputs)];
}

/**
 * A pick of one column: from the node's own last run if it lists them (an Interactive Map's
 * layers), otherwise straight from what's connected to it, so the list is there before the
 * node first runs.
 */
function ColumnSelect({ id, nodeId, value, own, input, noneLabel, onChange }) {
  const columns = useColumns(nodeId, own, input);
  if (!columns.length) return <p className="gf-hint">Connect data and run it, to list its columns.</p>;
  return (
    <select id={id} className="gf-input gf-select nodrag nowheel" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">{noneLabel ?? 'None'}</option>
      {columns.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </select>
  );
}

/**
 * Filter's conditions: a row each of column, comparison and value, with buttons to add and
 * remove rows. The columns come from what's connected. Stored as JSON: [{column, op, value}].
 */
function ConditionsField({ id, nodeId, value, onChange }) {
  const columns = useColumns(nodeId);
  const edges = useEdges();
  const nodes = useNodes();
  const inputs = edges.filter((e) => e.target === nodeId).map((e) => nodes.find((n) => n.id === e.source)?.data.result);
  const names = valueNames(inputs);
  // Date columns get the date wheel for their value
  const dates = new Set(inputs.flatMap((r) => Object.keys(r?.dateFormats ?? {})));
  const saved = filterConditions(value);
  const rows = saved.length ? saved : [{ column: '', op: '>', value: '' }];
  const save = (next) => onChange(JSON.stringify(next));
  const update = (i, patch) => save(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div id={id} className="gf-conditions nodrag nowheel">
      {rows.map((row, i) => (
        <Fragment key={i}>
        <div className="gf-conditions__row">
          <select className="gf-input gf-select" value={row.column ?? ''} onChange={(e) => update(i, { column: e.target.value })} aria-label={`Condition ${i + 1} column`}>
            <option value="">Column</option>
            {[...new Set([...columns, ...(row.column ? [row.column] : [])])].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select className="gf-input gf-select" value={row.op ?? '>'} onChange={(e) => update(i, { op: e.target.value })} aria-label={`Condition ${i + 1} comparison`}>
            {FILTER_OPERATORS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          {['empty', 'notempty'].includes(row.op) ? (
            <span />
          ) : (
            <>
              <input className="gf-input" list={`${id}-names`} value={row.value ?? ''} onChange={(e) => update(i, { value: e.target.value })} placeholder="Value" aria-label={`Condition ${i + 1} value`} />
              {i === 0 && <datalist id={`${id}-names`}>{names.map((n) => <option key={n} value={n} />)}</datalist>}
            </>
          )}
          <button
            type="button"
            className="gf-icon-btn gf-icon-btn--small"
            onClick={() => save(rows.filter((_, j) => j !== i))}
            disabled={rows.length === 1 && !row.column}
            aria-label={`Remove condition ${i + 1}${row.column ? `, ${conditionText(row)}` : ''}`}
            title="Remove"
          >
            ×
          </button>
        </div>
        {dates.has(row.column) && !['empty', 'notempty', 'contains'].includes(row.op) && (
          <DateTimeValue id={`${id}-date-${i}`} value={row.value} onChange={(v) => update(i, { value: v })} label={`Condition ${i + 1} date`} />
        )}
        </Fragment>
      ))}
      <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => save([...rows, { column: '', op: '>', value: '' }])}>
        + Add condition
      </button>
    </div>
  );
}

/** Data steps: its steps in words, and a button to edit them in the Data tab under the canvas. */
function StepsField({ nodeId, value }) {
  const { editSteps } = useUi();
  const steps = parseSteps(value);
  return (
    <div className="gf-steps-field nodrag">
      {steps.length ? (
        <ol>
          {steps.map((s) => (
            <li key={s.id} className={s.off ? 'is-off' : ''}>{stepWords(s)}</li>
          ))}
        </ol>
      ) : (
        <p className="gf-hint">No steps yet.</p>
      )}
      <button type="button" className="gf-btn gf-btn--ghost gf-btn--block" onClick={() => editSteps(nodeId)}>
        Edit steps
      </button>
    </div>
  );
}

/** All of a node's settings that aren't hidden by its current choices. */
export default function ParamFields({ nodeId, def, data, compact = false }) {
  const { updateParam, runNode, running } = useWorkflow();
  const visible = def.params.filter((p) => !p.hidden?.(data));
  if (!visible.length) return null;

  return (
    <div className={`gf-fields ${compact ? 'gf-fields--compact' : ''}`}>
      {visible.map((shown) => {
        // A label can depend on the other settings, like a Plot's "X axis" that reads "Groups" for a bar
        const param = { ...shown, label: resolve(shown.label, data), noneLabel: resolve(shown.noneLabel, data) };
        const value = data[param.key];
        const set = (v) => updateParam(nodeId, param.key, v);
        const id = `${nodeId}-${param.key}`;

        let control;
        switch (param.type) {
          case 'text':
            control = (
              <input
                id={id}
                className={`gf-input nodrag ${param.mono ? 'gf-mono' : ''}`}
                type="text"
                value={value ?? ''}
                placeholder={param.placeholder}
                spellCheck={false}
                onChange={(e) => set(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !running) runNode(nodeId);
                }}
              />
            );
            break;
          case 'number':
            control = (
              <input
                id={id}
                className="gf-input nodrag nowheel"
                type="number"
                value={value ?? ''}
                min={param.min}
                max={param.max}
                step={param.step ?? 'any'}
                onChange={(e) => set(e.target.value === '' ? '' : Number(e.target.value))}
              />
            );
            break;
          case 'date':
            control = (
              <DateWheel
                id={id}
                value={value}
                onChange={set}
                label={param.label}
                min={param.notBefore ? data[param.notBefore] : undefined}
                max={param.notAfter ? data[param.notAfter] : undefined}
              />
            );
            break;
          case 'select':
            control = (
              <select id={id} className="gf-input gf-select nodrag nowheel" value={value} onChange={(e) => set(e.target.value)}>
                {param.options.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            );
            break;
          case 'segmented':
            control = (
              <div className="gf-segmented nodrag" role="radiogroup" aria-labelledby={`${id}-label`}>
                {param.options.map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={String(value) === String(v)}
                    className={String(value) === String(v) ? 'is-active' : ''}
                    onClick={() => set(v)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            );
            break;
          case 'slider':
            control = (
              <div className="gf-slider">
                <input
                  id={id}
                  className="nodrag nowheel"
                  type="range"
                  min={param.min}
                  max={param.max}
                  step={param.step}
                  value={value}
                  style={{ '--fill': `${((value - param.min) / (param.max - param.min)) * 100}%` }}
                  onChange={(e) => set(Number(e.target.value))}
                />
                <output htmlFor={id} className="gf-mono">
                  {param.percent ? `${Math.round(value * 100)}%` : value}
                </output>
              </div>
            );
            break;
          case 'refresh':
            control = (
              <button
                id={id}
                type="button"
                className="gf-btn gf-btn--small nodrag"
                disabled={running}
                onClick={() => {
                  set(String(Date.now()));
                  setTimeout(() => runNode(nodeId), 0);   // after the new key is saved
                }}
              >
                Download again
              </button>
            );
            break;
          case 'color':
            control = (
              <div className="gf-color-field">
                <input id={id} className="nodrag" type="color" value={value || param.placeholder} onChange={(e) => set(e.target.value)} />
                <span className="gf-mono">{value || 'Default'}</span>
                {value && (
                  <button type="button" className="gf-btn gf-btn--ghost gf-btn--small" onClick={() => set('')}>
                    Reset
                  </button>
                )}
              </div>
            );
            break;
          case 'folder':
          case 'file':
            control = <FileField nodeId={nodeId} param={param} value={value} serverFile={data.serverFile} />;
            break;
          case 'column':
            control = <ColumnSelect id={id} nodeId={nodeId} value={value} own={data.result?.allColumns} input={param.input} noneLabel={param.noneLabel} onChange={set} />;
            break;
          case 'conditions':
            control = <ConditionsField id={id} nodeId={nodeId} value={value} onChange={set} />;
            break;
          case 'layers':
            control = <LayerStackField id={id} nodeId={nodeId} value={value} featureOpacity={data.alpha ?? 0.6} compact={compact} onChange={set} />;
            break;
          case 'columns':
            control = <ColumnsField id={id} nodeId={nodeId} value={value} own={data.result?.allColumns} onChange={set} />;
            break;
          case 'colormap':
            control = <ColormapPicker id={id} value={value} reverse={Boolean(data.reverse)} onChange={set} />;
            break;
          case 'compass':
            control = <CompassDial id={id} value={value} step={param.step} onChange={set} />;
            break;
          case 'elevation':
            control = <ElevationDial id={id} value={value} min={param.min} max={param.max} step={param.step} onChange={set} />;
            break;
          case 'place':
            control = (
              <PlaceField
                id={id}
                value={value}
                place={data.place}
                placeholder={param.placeholder}
                onTextChange={(text) => {
                  // Typing again means the earlier pick no longer matches, so forget it
                  set(text);
                  if (data.place) updateParam(nodeId, 'place', null);
                }}
                onPick={(candidate) => {
                  set(candidate.name);
                  updateParam(nodeId, 'place', candidate);
                }}
                onEnter={() => !running && runNode(nodeId)}
              />
            );
            break;
          case 'toggle':
            return (
              <div className="gf-field" key={param.key}>
                <label htmlFor={id} className="gf-toggle nodrag">
                  <input id={id} type="checkbox" checked={Boolean(value)} onChange={(e) => set(e.target.checked)} />
                  {param.label}
                </label>
                {!compact && param.hint && <p className="gf-hint">{param.hint}</p>}
              </div>
            );
          case 'datasteps':
            control = <StepsField nodeId={nodeId} value={value} />;
            break;
          default:
            control = null;
        }

        return (
          <div className="gf-field" key={param.key}>
            <label id={`${id}-label`} htmlFor={id} className="gf-label">
              {param.label}
              {param.suffix && <span className="gf-label__suffix">{param.suffix}</span>}
            </label>
            {control}
            {!compact && param.hint && <p className="gf-hint">{param.hint}</p>}
          </div>
        );
      })}
    </div>
  );
}
