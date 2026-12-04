/**
 * A sticky note: a comment left on the canvas for later, like "check the slope breaks with the
 * survey team". It isn't a step, so it has no connectors, never runs and isn't counted. It's saved
 * and exported with the workflow, and can be moved, resized, recoloured, formatted and deleted.
 *
 * The text is formatted with the bar that appears above a selected note (or Ctrl+B, Ctrl+I and
 * Ctrl+U), and kept as HTML in `data.html`, cleaned by noteHtml.js. `data.text` keeps the plain text.
 * A note can also be written in Markdown (`data.mode` 'markdown', source in `data.markdown`): it shows
 * the source while being edited and the formatted text otherwise.
 */
import { useEffect, useRef, useState } from 'react';
import { NodeResizer, useReactFlow } from '@xyflow/react';
import Icon from '../components/Icon.jsx';
import { cleanNoteHtml, markdownToNoteHtml, noteHtmlToMarkdown, NOTE_TEXT_SIZES, textToNoteHtml } from './noteHtml.js';

export const NOTE_TYPE = 'StickyNote';
export const NOTE_SIZE = { width: 220, height: 160 };
// Pastel papers. 'green' is shown as Mint; the stored names stay so older notes keep their colour.
export const NOTE_COLORS = ['yellow', 'peach', 'pink', 'lavender', 'blue', 'green'];
const COLOR_NAMES = { yellow: 'Yellow', peach: 'Peach', pink: 'Pink', lavender: 'Lavender', blue: 'Blue', green: 'Mint' };
// A note is only dragged by its top bar, so the text can be selected with the mouse
export const NOTE_DRAG_HANDLE = '.gf-note__bar';

/** A new note at `position`. */
export function createNote(position) {
  return { id: `note_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, type: NOTE_TYPE, position, ...NOTE_SIZE, dragHandle: NOTE_DRAG_HANDLE, data: { text: '', html: '', color: 'yellow' } };
}

const FORMATS = [
  ['bold', 'B', 'Bold (Ctrl+B)'],
  ['italic', 'I', 'Italic (Ctrl+I)'],
  ['underline', 'U', 'Underline (Ctrl+U)'],
  ['strikeThrough', 'S', 'Strikethrough'],
];
const label = (c) => COLOR_NAMES[c];

/** Which formats the text at the cursor has, so their buttons show as pressed. */
function currentFormats() {
  const on = Object.fromEntries(FORMATS.map(([cmd]) => [cmd, document.queryCommandState(cmd)]));
  on.list = document.queryCommandState('insertUnorderedList');
  // The browser guesses the size from the pixels, so read it from the nearest size tag instead
  let node = document.getSelection()?.anchorNode;
  while (node && !node.classList?.contains('gf-note__text') && !(node.tagName === 'FONT' && node.getAttribute('size'))) node = node.parentNode;
  on.size = node?.tagName === 'FONT' ? node.getAttribute('size') : '3';
  return on;
}

export default function StickyNote({ id, data, selected }) {
  const { updateNodeData, deleteElements } = useReactFlow();
  const color = NOTE_COLORS.includes(data.color) ? data.color : 'yellow';
  const editor = useRef(null);
  const [formats, setFormats] = useState({});
  const markdown = data.mode === 'markdown';
  const [editingMd, setEditingMd] = useState(false);

  // The text is shown once, cleaned (and again after switching back from Markdown). After that the
  // editor holds it while you type, so the cursor isn't reset on every key. Older notes only have plain text.
  useEffect(() => {
    if (editor.current) editor.current.innerHTML = data.html != null ? cleanNoteHtml(data.html) : textToNoteHtml(data.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markdown]);

  // Switching keeps the content: formatting becomes Markdown, and Markdown becomes formatting
  const toggleMarkdown = () => {
    if (markdown) {
      const html = markdownToNoteHtml(data.markdown);
      const div = document.createElement('div');
      div.innerHTML = html;
      updateNodeData(id, { mode: null, html, text: div.textContent.trim() });
      setEditingMd(false);
    } else {
      const source = noteHtmlToMarkdown(editor.current?.innerHTML ?? data.html ?? textToNoteHtml(data.text));
      updateNodeData(id, { mode: 'markdown', markdown: source, text: source.trim() });
      setEditingMd(true);
    }
  };

  // Keep the pressed buttons in step with the cursor while this note is being edited
  useEffect(() => {
    const onChange = () => {
      if (editor.current?.contains(document.getSelection()?.anchorNode)) setFormats(currentFormats());
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, []);

  const save = () => {
    const el = editor.current;
    updateNodeData(id, { html: el.innerHTML, text: el.innerText.trim() });
  };
  // Formatting acts on the selected text, or on what you type next
  const apply = (cmd, value) => {
    editor.current?.focus();
    document.execCommand(cmd, false, value);
    setFormats(currentFormats());
    save();
  };
  // Buttons keep the text selection rather than taking the focus
  const keepSelection = (e) => e.preventDefault();

  return (
    <div className={`gf-note gf-note--${color}`}>
      <NodeResizer isVisible={selected} minWidth={160} minHeight={90} lineClassName="gf-note__resize" handleClassName="gf-note__handle" />

      <div className="gf-note__format nodrag nopan" role="toolbar" aria-label="Note formatting">
        <button
          type="button"
          className={`gf-note__fmt gf-note__md ${markdown ? 'is-active' : ''}`}
          onMouseDown={keepSelection}
          onClick={toggleMarkdown}
          aria-pressed={markdown}
          aria-label="Write in Markdown"
          title={markdown ? 'Back to the formatting buttons' : 'Write in Markdown'}
        >
          M↓
        </button>
        <span className="gf-note__sep" aria-hidden="true" />
        {!markdown && (<>
        {FORMATS.map(([cmd, text, title]) => (
          <button
            key={cmd}
            type="button"
            className={`gf-note__fmt gf-note__fmt--${cmd} ${formats[cmd] ? 'is-active' : ''}`}
            onMouseDown={keepSelection}
            onClick={() => apply(cmd)}
            aria-pressed={Boolean(formats[cmd])}
            aria-label={title}
            title={title}
          >
            {text}
          </button>
        ))}
        <button
          type="button"
          className={`gf-note__fmt ${formats.list ? 'is-active' : ''}`}
          onMouseDown={keepSelection}
          onClick={() => apply('insertUnorderedList')}
          aria-pressed={Boolean(formats.list)}
          aria-label="Bullet list"
          title="Bullet list"
        >
          •≡
        </button>
        <span className="gf-note__sep" aria-hidden="true" />
        <span className="gf-note__sizes" role="group" aria-label="Text size">
          {NOTE_TEXT_SIZES.map(([size, name]) => (
            <button
              key={size}
              type="button"
              className={`gf-note__fmt gf-note__size gf-note__size--${size} ${formats.size === size ? 'is-active' : ''}`}
              onMouseDown={keepSelection}
              onClick={() => apply('fontSize', size)}
              aria-pressed={formats.size === size}
              aria-label={`${name} text`}
              title={`${name} text`}
            >
              A
            </button>
          ))}
        </span>
        <span className="gf-note__sep" aria-hidden="true" />
        </>)}
        <span className="gf-note__colors" role="group" aria-label="Note colour">
          {NOTE_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`gf-note__swatch gf-note--${c} ${c === color ? 'is-active' : ''}`}
              onMouseDown={keepSelection}
              onClick={() => updateNodeData(id, { color: c })}
              aria-label={label(c)}
              aria-pressed={c === color}
              title={label(c)}
            />
          ))}
        </span>
      </div>

      {/* The top bar is where the note is dragged from */}
      <div className="gf-note__bar" title="Drag to move">
        <span className="gf-note__grip" aria-hidden="true">
          <Icon name="grip" size={14} />
        </span>
        <button type="button" className="gf-note__delete nodrag" onClick={() => deleteElements({ nodes: [{ id }] })} aria-label="Delete note" title="Delete note">
          ×
        </button>
      </div>
      {markdown ? (
        editingMd ? (
          <textarea
            className="gf-note__text gf-note__source nodrag nowheel"
            value={data.markdown ?? ''}
            onChange={(e) => updateNodeData(id, { markdown: e.target.value, text: e.target.value.trim() })}
            onBlur={() => setEditingMd(false)}
            autoFocus
            spellCheck
            aria-label="Note, in Markdown"
            placeholder="Write in Markdown: # heading, **bold**, *italic*, - list, [link](https://…)"
          />
        ) : (
          // Click the note to edit its Markdown; clicking a link opens it instead
          <div
            className={`gf-note__text gf-note__md-view nodrag nowheel ${data.text ? '' : 'is-empty'}`}
            data-placeholder="Click to write in Markdown…"
            tabIndex={0}
            role="button"
            aria-label="Note in Markdown. Press Enter to edit."
            onClick={(e) => {
              if (!e.target.closest('a')) setEditingMd(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target === e.currentTarget) {
                e.preventDefault();
                setEditingMd(true);
              }
            }}
            dangerouslySetInnerHTML={{ __html: markdownToNoteHtml(data.markdown) }}
          />
        )
      ) : (
      <div
        ref={editor}
        className={`gf-note__text nodrag nowheel ${data.text ? '' : 'is-empty'}`}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Note"
        data-placeholder="Write a note…"
        spellCheck
        onInput={save}
        // Pasting brings in plain text only, never another page's markup
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
        }}
      />
      )}
    </div>
  );
}
