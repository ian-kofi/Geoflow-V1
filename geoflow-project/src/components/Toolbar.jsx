import { useReactFlow } from '@xyflow/react';
import Icon from './Icon.jsx';
import { setCollapsed } from '../nodes/registry.js';
import { useWorkflow } from '../workflow/WorkflowContext.jsx';

/**
 * The bar at the top of the canvas: Run (or Stop while running), run everything again, a
 * progress bar, collapse or expand all nodes, add a sticky note, light or dark mode, and show
 * or hide the right hand panel.
 */
export default function Toolbar({ counts, inspectorOpen, onToggleInspector, theme, onToggleTheme, onAddNote }) {
  const { runAll, stop, running } = useWorkflow();
  const { setNodes } = useReactFlow();
  const allCollapsed = counts.total > 0 && counts.collapsed === counts.total;
  const setAllCollapsed = (collapsed) => setNodes((nodes) => nodes.map((n) => setCollapsed(n, collapsed)));
  const progress = counts.total ? (counts.done / counts.total) * 100 : 0;

  return (
    <div className="gf-toolbar">
      {running ? (
        <button type="button" className="gf-btn gf-btn--danger" onClick={stop} title="Stop (Esc)">
          <Icon name="stop" size={16} /> Stop
        </button>
      ) : (
        <button
          type="button"
          className="gf-btn gf-btn--primary"
          onClick={(e) => runAll({ force: e.shiftKey })}
          disabled={!counts.total}
          title="Run changed nodes (Ctrl+Enter). Shift+click re-runs everything."
        >
          <Icon name="play" size={16} /> Run workflow
        </button>
      )}
      <button
        type="button"
        className="gf-icon-btn"
        onClick={() => runAll({ force: true })}
        disabled={running || !counts.total}
        title="Run every node again, even ones that haven't changed"
        aria-label="Run every node again"
      >
        <Icon name="refresh" size={16} />
      </button>

      <div className="gf-toolbar__divider" />

      <div className="gf-progress" title={`${counts.done} of ${counts.total} nodes up to date`}>
        <div className="gf-progress__label">
          <span className="gf-mono">
            {counts.done}/{counts.total}
          </span>{' '}
          up to date
          {counts.error > 0 && <span className="gf-progress__err"> · {counts.error} failed</span>}
        </div>
        <div className="gf-progress__track">
          <div className={`gf-progress__bar ${running ? 'is-running' : ''}`} style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="gf-toolbar__divider" />

      <button
        type="button"
        className="gf-icon-btn"
        onClick={() => setAllCollapsed(!allCollapsed)}
        disabled={!counts.total}
        title={allCollapsed ? 'Expand all nodes' : 'Collapse all nodes'}
        aria-label={allCollapsed ? 'Expand all nodes' : 'Collapse all nodes'}
      >
        <Icon name={allCollapsed ? 'expandAll' : 'collapseAll'} size={16} />
      </button>

      <button type="button" className="gf-icon-btn" onClick={onAddNote} title="Add a sticky note" aria-label="Add a sticky note">
        <Icon name="note" size={16} />
      </button>

      <button
        type="button"
        className="gf-icon-btn"
        onClick={onToggleTheme}
        title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      >
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
      </button>
      <button
        type="button"
        className={`gf-icon-btn ${inspectorOpen ? 'is-active' : ''}`}
        onClick={onToggleInspector}
        title="Toggle inspector"
        aria-label="Show the side panel"
        aria-pressed={inspectorOpen}
      >
        <Icon name="panel" size={16} />
      </button>
    </div>
  );
}
