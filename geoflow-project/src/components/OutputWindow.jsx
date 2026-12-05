/**
 * The output window, opened by clicking a node's output connector (or the Output data button in
 * the Inspector). It shows what the node did and what it made, so people can see what happens
 * inside each step: the settings and inputs it used, then its result as tables, such as the
 * classes and their areas, how a raster's values are spread, or a vector's attribute table.
 */
import { useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { API_URL } from '../config.js';
import { NODE_TYPES } from '../nodes/registry.js';
import { conditionText, filterConditions, keptColumns } from '../nodes/spatialNodes.js';

/** A setting's value in words: the option's label for a list, Yes or No for a toggle. */
function settingText(param, value) {
  if (param.type === 'columns') return value === '[]' ? 'None' : keptColumns(value).join(', ') || 'All columns';
  if (param.type === 'conditions') return filterConditions(value).filter((c) => c.column).map(conditionText).join('; ') || 'None';
  if (value === undefined || value === null || value === '') return 'not set';
  if (param.options) return param.options.find(([v]) => String(v) === String(value))?.[1] ?? String(value);
  if (param.type === 'toggle') return value ? 'Yes' : 'No';
  if (param.type === 'file' || param.type === 'folder') return value.count ? `${value.count} file${value.count === 1 ? '' : 's'}` : 'none';
  if (param.percent) return `${Math.round(value * 100)}%`;
  return String(value);
}

const cellText = (v) => (v === null || v === undefined ? '' : typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 4 }) : String(v));

/** One table from the backend. A Colour column shows swatches, and a bar column draws its share. */
function DataTable({ table }) {
  const max = table.bars ? Math.max(...table.rows.map((r) => r[table.bars] ?? 0), 1) : 0;
  const numeric = new Set(table.columns.filter((c) => table.rows.some((r) => typeof r[c] === 'number')));
  return (
    <section className="gf-output__table">
      <h3>{table.title}</h3>
      <div className="gf-output__scroll">
        <table>
          <thead>
            <tr>
              {table.columns.map((c) => (
                <th key={c} scope="col" className={numeric.has(c) ? 'is-number' : undefined}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i}>
                {table.columns.map((c) => (
                  <td key={c} className={typeof row[c] === 'number' ? 'gf-mono is-number' : undefined}>
                    {c === 'Colour' ? (
                      <span className="gf-legend__swatch" style={{ background: row[c] }} title={row[c]} />
                    ) : c === table.bars ? (
                      <span className="gf-output__bar">
                        <i style={{ width: `${((row[c] ?? 0) / max) * 100}%` }} />
                        {cellText(row[c])}%
                      </span>
                    ) : (
                      cellText(row[c])
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The result's own file: a raster or vector to read on the server, or nothing to read. */
function resultFile(r) {
  // exportPath: vector data after Change Coordinate System, in its new system
  return r?.rasterPath || r?.exportPath || r?.vectorPath || r?.layerGeojsonPath || r?.boundaryShpPath || r?.dataframePath || null;
}

export default function OutputWindow({ node, nodes, edges, onClose }) {
  const def = NODE_TYPES[node.type];
  const r = node.data.result;
  const path = resultFile(r);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    setData(null);
    setError(null);
    if (!path) return undefined;
    const controller = new AbortController();
    fetch(`${API_URL}/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, legend: r?.legend ?? null }),
      signal: controller.signal,
    })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.detail || `The server couldn't read this result (HTTP ${res.status}).`);
        setData(body);
      })
      .catch((err) => err.name !== 'AbortError' && setError(err.message));
    return () => controller.abort();
  }, [path, r?.legend]);

  const label = (id) => NODE_TYPES[nodes.find((n) => n.id === id)?.type]?.label ?? id;
  const inputs = edges
    .filter((e) => e.target === node.id)
    .map((e) => `${label(e.source)}${e.targetHandle && def.inputs ? ` into ${def.inputs.find((i) => i.id === e.targetHandle)?.label}` : ''}`);
  const settings = def.params
    .filter((p) => !p.hidden?.(node.data))
    .map((p) => (typeof p.label === 'function' ? { ...p, label: p.label(node.data) } : p));

  return (
    <div className="gf-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="gf-dialog gf-output" role="dialog" aria-modal="true" aria-labelledby="output-title">
        <header className="gf-dialog__head">
          <div>
            <h2 id="output-title">Output of {def.label}</h2>
            <p>{def.description}</p>
          </div>
          <button type="button" className="gf-icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </header>

        <section className="gf-output__how">
          <h3>What it used</h3>
          <dl className="gf-details">
            <div className="gf-detail">
              <dt>Inputs</dt>
              <dd>{def.hasInput === false ? 'None, this step starts a workflow' : inputs.join(', ') || 'Nothing connected'}</dd>
            </div>
            {settings.map((p) => (
              <div className="gf-detail" key={p.key}>
                <dt>{p.label}</dt>
                <dd>{settingText(p, node.data[p.key])}</dd>
              </div>
            ))}
            {node.data.elapsed != null && (
              <div className="gf-detail">
                <dt>Run time</dt>
                <dd className="gf-mono">{node.data.elapsed.toFixed(1)}s</dd>
              </div>
            )}
          </dl>
        </section>

        {!r ? (
          <p className="gf-hint">Run this step to see what it makes.</p>
        ) : node.type === 'LocationNode' ? (
          <section className="gf-output__how">
            <h3>The place it passes on</h3>
            <dl className="gf-details">
              {[
                ['Name', r.place?.displayName ?? r.location],
                ['Kind', r.place?.kind],
                ['Centre', r.place && `${r.place.lat.toFixed(4)}, ${r.place.lon.toFixed(4)}`],
                ['Box (south, north, west, east)', r.place?.bbox?.map((v) => v.toFixed(3)).join(', ')],
                ['OpenStreetMap id', r.place?.id],
              ]
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div className="gf-detail" key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
            </dl>
          </section>
        ) : null}

        {r && path && !data && !error && <p className="gf-hint">Reading the result…</p>}
        {error && (
          <div className="gf-alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}
        {data && (
          <>
            <section className="gf-output__how">
              <h3>What it made: {{ raster: 'a raster', vector: 'vector data', table: 'a table (DataFrame)' }[data.kind]}</h3>
              <dl className="gf-details">
                {/* The step's own notes (like From and To, or what was kept) first, then what the file holds */}
                {Object.entries({ ...(r.details ?? {}), ...data.summary }).map(([k, v]) => (
                  <div className="gf-detail" key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
            {data.tables.map((t) => (
              <DataTable key={t.title} table={t} />
            ))}
          </>
        )}
        {r && !path && r.outputImageUrl && (
          <section className="gf-output__how">
            <h3>What it made: a picture</h3>
            <img className="gf-output__picture" src={r.outputImageUrl} alt={`${def.label} output`} />
          </section>
        )}
      </div>
    </div>
  );
}
