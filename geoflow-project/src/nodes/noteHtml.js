/**
 * A sticky note's formatted text is kept as HTML. Saved and imported workflows can hold anything,
 * so before that HTML is shown it is rebuilt keeping only the formatting a note can make: bold,
 * italic, underline, text size, line breaks and bullet lists. Every other tag is replaced by its
 * text, every attribute but a text size is dropped, and scripts, styles and the like go entirely.
 */

// Tags a note can contain, and the ones whose contents are dropped along with them
const KEEP = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'FONT', 'BR', 'DIV', 'P', 'UL', 'OL', 'LI', 'SPAN']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'NOSCRIPT', 'TITLE', 'HEAD', 'LINK', 'META']);

/** The text sizes the formatting bar offers, as [the browser's size number, label]. */
export const NOTE_TEXT_SIZES = [
  ['2', 'Small'],
  ['3', 'Normal'],
  ['5', 'Large'],
  ['6', 'Huge'],
];
const SIZES = new Set(['1', '2', '3', '4', '5', '6', '7']);

function copyInto(target, source, doc) {
  for (const child of source.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      target.appendChild(doc.createTextNode(child.textContent));
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = child.tagName.toUpperCase();
      if (DROP.has(tag)) continue;
      if (!KEEP.has(tag)) {
        copyInto(target, child, doc);   // keep the text, lose the tag
        continue;
      }
      const clean = doc.createElement(tag.toLowerCase());
      const size = child.getAttribute('size');
      if (tag === 'FONT' && SIZES.has(size)) clean.setAttribute('size', size);
      copyInto(clean, child, doc);
      target.appendChild(clean);
    }
  }
}

/** The note HTML with only the allowed formatting left. */
export function cleanNoteHtml(html) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(`<body>${String(html)}</body>`, 'text/html');
  const out = document.createElement('div');
  copyInto(out, doc.body, document);
  return out.innerHTML;
}

/** Plain text as note HTML, for notes saved before formatting existed. */
export function textToNoteHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML.replace(/\n/g, '<br>');
}
