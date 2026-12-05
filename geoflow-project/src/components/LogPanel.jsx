import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { useLogs } from '../workflow/WorkflowContext.jsx';
import DataStepsPane, { useDataInput } from './DataStepsPane.jsx';

const HEIGHT_KEY = 'geoflow:console-height';
const MIN_HEIGHT = 80;
const savedHeight = () => {
  try {
    return Number(localStorage.getItem(HEIGHT_KEY)) || 172;
  } catch {
    return 172;
  }
};

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * The Console bar along the bottom of the canvas. Closed, it shows the latest message and a
 * count of errors. Open, it lists every message from this session, scrolled to the newest.
 * The dotted handle above it drags to make it taller or shorter (and opens it), like VS Code's panel.
 * A second tab, Data, edits the Data steps node picked last (`dataNodeId`); a change of
 * `openData` ({ n }) opens it.
 */
export default function LogPanel({ dataNodeId = null, openData }) {
  const { logs, clearLogs } = useLogs();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('console');
  const { parentLabel } = useDataInput(dataNodeId);
  useEffect(() => {
    if (openData?.n) {
      setTab('data');
      setOpen(true);
      setHeight((h) => clamp(Math.max(h, 320))); // room for the step list and the table
    }
  }, [openData]);
  const listRef = useRef(null);
  const [height, setHeight] = useState(savedHeight);
  const clamp = (h) => Math.max(MIN_HEIGHT, Math.min(Math.round(window.innerHeight * 0.7), Math.round(h)));
  useEffect(() => {
    try {
      localStorage.setItem(HEIGHT_KEY, String(height));
    } catch {
      /* storage isn't available, so the height just won't be remembered */
    }
  }, [height]);

  const onPointerDown = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const start = open ? height : 0;
    const move = (ev) => {
      setOpen(true);
      setHeight(clamp(start + startY - ev.clientY));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-resizing-rows');
    };
    document.body.classList.add('is-resizing-rows');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const last = logs[logs.length - 1];
  const errors = logs.filter((l) => l.level === 'error').length;

  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [logs, open]);

  return (
    <>
    <div
      className="gf-console__height"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Console height"
      aria-valuenow={open ? height : 0}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        const step = { ArrowUp: 24, ArrowDown: -24 }[e.key];
        if (step) {
          e.preventDefault();
          setOpen(true);
          setHeight((h) => clamp(h + step));
        }
      }}
    >
      <span className="gf-sash-dots" aria-hidden="true" />
    </div>
    <div className={`gf-console ${open ? 'is-open' : ''}`}>
      <div className="gf-console__bar" role="tablist">
        {[['console', 'Console'], ['data', parentLabel ? `Data: ${parentLabel}` : 'Data']].map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={open && tab === id}
            className="gf-console__tab"
            onClick={() => {
              if (open && tab === id) setOpen(false);
              else {
                setTab(id);
                setOpen(true);
              }
            }}
          >
            {id === 'console' && <Icon name="terminal" size={16} />}
            {label}
            {id === 'console' && errors > 0 && <span className="gf-badge gf-badge--error">{errors}</span>}
          </button>
        ))}
        <button type="button" className="gf-console__toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Close the panel' : 'Open the panel'}>
          {!open && last && <span className={`gf-console__last gf-log--${last.level}`}>{last.message}</span>}
          <Icon name="chevron" size={16} className="gf-console__chevron" />
        </button>
      </div>
      {open && tab === 'data' && (
        <div className="gf-console__body gf-console__body--data" style={{ height }}>
          <DataStepsPane nodeId={dataNodeId} />
        </div>
      )}
      {open && tab === 'console' && (
        <div className="gf-console__body" style={{ height }}>
          <div ref={listRef} className="gf-console__list" aria-live="polite">
            {logs.length === 0 && <div className="gf-console__empty">Run a node to see activity here.</div>}
            {logs.map((l) => (
              <div key={l.id} className={`gf-log gf-log--${l.level}`}>
                <span className="gf-log__time gf-mono">{timeFormat.format(l.time)}</span>
                <span className="gf-log__msg">{l.message}</span>
              </div>
            ))}
          </div>
          {logs.length > 0 && (
            <button type="button" className="gf-btn gf-btn--ghost gf-btn--small gf-console__clear" onClick={clearLogs}>
              Clear
            </button>
          )}
        </div>
      )}
    </div>
    </>
  );
}
