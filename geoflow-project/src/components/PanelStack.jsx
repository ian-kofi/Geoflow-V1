/**
 * The right hand panel's windows, arranged like VS Code's side bar: each window has a title bar
 * to collapse it, drag the bar between two windows to resize them, and drag a title onto
 * another to reorder them (the arrow buttons in a title do the same from the keyboard). The
 * panel's left edge drags to make it wider. The layout is remembered in the browser.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';

const LAYOUT_KEY = 'geoflow:panel-layout';
const MIN_OPEN = 112;                 // smallest height of an open window, title bar included (as in index.css)
const MIN_WIDTH = 280;
const MAX_WIDTH = 900;
export const DEFAULT_LAYOUT = {
  width: 360,
  order: ['settings', 'output', 'analysis', 'result', 'map'],
  collapsed: { analysis: true, result: true },
  sizes: { map: 1.5 },               // how much of the free height each open window takes
};

/** The saved layout (or the default), and functions to change it and to start over. */
export function usePanelLayout() {
  const [layout, setLayout] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY));
      return saved?.order ? { ...DEFAULT_LAYOUT, ...saved } : DEFAULT_LAYOUT;
    } catch {
      return DEFAULT_LAYOUT;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      /* storage isn't available, so the layout just won't be remembered */
    }
  }, [layout]);
  const reset = useCallback(() => setLayout(DEFAULT_LAYOUT), []);
  return [layout, setLayout, reset];
}

/** The handle on the panel's left edge that sets its width (the app reads it as --inspector-w). */
export function WidthHandle({ width, onChange }) {
  const ref = useRef(null);
  // The app's grid sizes its right column from this
  useLayoutEffect(() => {
    ref.current?.closest('.gf-app')?.style.setProperty('--inspector-w', `${width}px`);
  }, [width]);
  const clamp = (w) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(w)));
  const onPointerDown = (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const start = width;
    const move = (ev) => onChange(clamp(start + startX - ev.clientX));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-resizing');
    };
    document.body.classList.add('is-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div
      ref={ref}
      className="gf-panel__width"
      role="separator"
      aria-orientation="vertical"
      aria-label="Panel width"
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        const step = { ArrowLeft: 24, ArrowRight: -24 }[e.key];
        if (step) {
          e.preventDefault();
          onChange(clamp(width + step));
        }
      }}
    >
      <span className="gf-sash-dots gf-sash-dots--vertical" aria-hidden="true" />
    </div>
  );
}

/**
 * The windows, in the layout's order. `windows` is a list of {id, title, icon, content}.
 * `reveal` ({id, n}) opens a window and scrolls to it, for Show on map and similar.
 */
export default function PanelStack({ windows, layout, setLayout, reveal }) {
  const bodies = useRef({});
  const [dragging, setDragging] = useState(null);
  const ids = windows.map((w) => w.id);
  const order = [...layout.order.filter((id) => ids.includes(id)), ...ids.filter((id) => !layout.order.includes(id))];
  const byId = Object.fromEntries(windows.map((w) => [w.id, w]));
  const isOpen = (id) => !layout.collapsed[id];

  useEffect(() => {
    if (!reveal) return;
    setLayout((l) => ({ ...l, collapsed: { ...l.collapsed, [reveal.id]: false } }));
    requestAnimationFrame(() => bodies.current[reveal.id]?.parentElement?.scrollIntoView({ block: 'nearest' }));
  }, [reveal, setLayout]);

  const setOrder = (next) => setLayout((l) => ({ ...l, order: next }));
  const move = (id, step) => {
    const i = order.indexOf(id);
    const next = [...order];
    [next[i], next[i + step]] = [next[i + step], next[i]];
    setOrder(next);
  };
  const toggle = (id) => setLayout((l) => ({ ...l, collapsed: { ...l.collapsed, [id]: isOpen(id) } }));

  // Resizing: the bar between two open windows trades height between them, keeping their total.
  // It works from the heights and sizes at the start, so the result follows the pointer exactly.
  // Whole windows are measured, since their flex sizes share out the height title bars included.
  const height = (id) => bodies.current[id]?.parentElement?.getBoundingClientRect().height ?? 0;
  const measure = (above, below) => ({
    a: height(above),
    b: height(below),
    total: (layout.sizes[above] ?? 1) + (layout.sizes[below] ?? 1),
  });
  const resize = (above, below, start, delta) => {
    const { a, b, total } = start;
    const nextA = Math.max(MIN_OPEN, Math.min(a + b - MIN_OPEN, a + delta));
    setLayout((l) => ({
      ...l,
      sizes: { ...l.sizes, [above]: (total * nextA) / (a + b), [below]: (total * (a + b - nextA)) / (a + b) },
    }));
  };
  const startResize = (above, below) => (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const start = measure(above, below);
    const moveTo = (ev) => resize(above, below, start, ev.clientY - startY);
    const up = () => {
      window.removeEventListener('pointermove', moveTo);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-resizing-rows');
    };
    document.body.classList.add('is-resizing-rows');
    window.addEventListener('pointermove', moveTo);
    window.addEventListener('pointerup', up);
  };

  // Reordering by dragging a title onto another window: before it or after it, by which half
  const onDrop = (target) => (e) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('application/geoflow-window');
    setDragging(null);
    if (!id || id === target) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    const next = order.filter((x) => x !== id);
    next.splice(next.indexOf(target) + (after ? 1 : 0), 0, id);
    setOrder(next);
  };

  return (
    <div className="gf-panel">
      {order.map((id, i) => {
        const w = byId[id];
        const open = isOpen(id);
        const nextOpen = open && order.slice(i + 1).find(isOpen);
        return (
          <section
            key={id}
            className={`gf-window ${open ? 'is-open' : ''} ${dragging === id ? 'is-dragging' : ''}`}
            style={open ? { flex: `${layout.sizes[id] ?? 1} 1 0px` } : undefined}
            onDragOver={(e) => dragging && e.preventDefault()}
            onDrop={onDrop(id)}
            aria-labelledby={`window-${id}`}
          >
            <header
              className="gf-window__bar"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('application/geoflow-window', id);
                e.dataTransfer.effectAllowed = 'move';
                setDragging(id);
              }}
              onDragEnd={() => setDragging(null)}
            >
              <button type="button" className="gf-window__toggle" onClick={() => toggle(id)} aria-expanded={open} id={`window-${id}`}>
                <Icon name="chevron" size={14} />
                <Icon name={w.icon} size={14} />
                <span>{w.title}</span>
              </button>
              <span className="gf-window__moves">
                <button type="button" className="gf-icon-btn gf-icon-btn--small" disabled={i === 0} onClick={() => move(id, -1)} aria-label={`Move ${w.title} up`} title="Move up">
                  ↑
                </button>
                <button type="button" className="gf-icon-btn gf-icon-btn--small" disabled={i === order.length - 1} onClick={() => move(id, 1)} aria-label={`Move ${w.title} down`} title="Move down">
                  ↓
                </button>
              </span>
            </header>
            {open && (
              <div className={`gf-window__body ${w.flush ? 'is-flush' : ''}`} ref={(el) => (bodies.current[id] = el)}>
                {w.content}
              </div>
            )}
            {nextOpen && (
              <div
                className="gf-window__resize"
                role="separator"
                aria-orientation="horizontal"
                aria-label={`Resize ${w.title} and ${byId[nextOpen].title}`}
                tabIndex={0}
                onPointerDown={startResize(id, nextOpen)}
                onKeyDown={(e) => {
                  const step = { ArrowUp: -24, ArrowDown: 24 }[e.key];
                  if (step) {
                    e.preventDefault();
                    resize(id, nextOpen, measure(id, nextOpen), step);
                  }
                }}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}
