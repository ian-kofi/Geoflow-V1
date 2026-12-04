/**
 * A sticky note: a comment left on the canvas for later, like "check the slope breaks with the
 * survey team". It isn't a step, so it has no connectors, never runs and isn't counted. It's saved
 * and exported with the workflow, and can be moved, resized, recoloured and deleted.
 */
import { NodeResizer, useReactFlow } from '@xyflow/react';
import Icon from '../components/Icon.jsx';

export const NOTE_TYPE = 'StickyNote';
export const NOTE_SIZE = { width: 220, height: 160 };
export const NOTE_COLORS = ['yellow', 'green', 'blue', 'pink'];
// A note is only dragged by its top bar, so the text can be selected with the mouse
export const NOTE_DRAG_HANDLE = '.gf-note__bar';

/** A new note at `position`. */
export function createNote(position) {
  return { id: `note_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, type: NOTE_TYPE, position, ...NOTE_SIZE, dragHandle: NOTE_DRAG_HANDLE, data: { text: '', color: 'yellow' } };
}

export default function StickyNote({ id, data, selected }) {
  const { updateNodeData, deleteElements } = useReactFlow();
  const color = NOTE_COLORS.includes(data.color) ? data.color : 'yellow';
  return (
    <div className={`gf-note gf-note--${color}`}>
      <NodeResizer isVisible={selected} minWidth={140} minHeight={90} lineClassName="gf-note__resize" handleClassName="gf-note__handle" />
      {/* The top bar is where the note is dragged from */}
      <div className="gf-note__bar" title="Drag to move">
        <span className="gf-note__grip" aria-hidden="true">
          <Icon name="grip" size={14} />
        </span>
        <span className="gf-note__colors nodrag" role="group" aria-label="Note colour">
          {NOTE_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`gf-note__swatch gf-note--${c} ${c === color ? 'is-active' : ''}`}
              onClick={() => updateNodeData(id, { color: c })}
              aria-label={`${c[0].toUpperCase()}${c.slice(1)}`}
              aria-pressed={c === color}
              title={`${c[0].toUpperCase()}${c.slice(1)}`}
            />
          ))}
        </span>
        <button type="button" className="gf-note__delete nodrag" onClick={() => deleteElements({ nodes: [{ id }] })} aria-label="Delete note" title="Delete note">
          ×
        </button>
      </div>
      <textarea
        className="gf-note__text nodrag nowheel"
        value={data.text ?? ''}
        onChange={(e) => updateNodeData(id, { text: e.target.value })}
        placeholder="Write a note…"
        aria-label="Note"
        spellCheck
      />
    </div>
  );
}
