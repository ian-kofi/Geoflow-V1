/**
 * A sticky note's text, kept either as formatted HTML (written with the formatting bar) or as
 * Markdown (shown formatted). Saved and imported workflows can hold anything, so all HTML is
 * rebuilt before it's shown, keeping only what a note can make: bold, italic, underline,
 * strikethrough, text sizes, headings, lists and checklists, quotes, code, tables and web links.
 * Every other tag is replaced by its text, attributes are dropped except a text size, a link's web
 * or email address and a checklist tick, and scripts, styles and images go entirely.
 */
import { marked } from 'marked';

// Tags a note can contain, and the ones whose contents are dropped along with them
const KEEP = new Set([
  'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'STRIKE', 'FONT', 'BR', 'DIV', 'P', 'SPAN',
  'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'CODE', 'HR',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'A', 'INPUT',
]);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'NOSCRIPT', 'TITLE', 'HEAD', 'LINK', 'META', 'IMG', 'VIDEO', 'AUDIO', 'FORM', 'BUTTON', 'SELECT', 'TEXTAREA']);
const SIZES = new Set(['1', '2', '3', '4', '5', '6', '7']);
const SAFE_LINK = /^(https?:|mailto:)/i;

/** The text sizes the formatting bar offers, as [the browser's size number, label]. */
export const NOTE_TEXT_SIZES = [
  ['2', 'Small'],
  ['3', 'Normal'],
  ['5', 'Large'],
  ['6', 'Huge'],
];

function copyInto(target, source, doc) {
  for (const child of source.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      target.appendChild(doc.createTextNode(child.textContent));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = child.tagName.toUpperCase();
    if (DROP.has(tag)) continue;
    if (!KEEP.has(tag)) {
      copyInto(target, child, doc);   // keep the text, lose the tag
      continue;
    }
    if (tag === 'INPUT') {
      // Only a checklist tick, which can't be changed from the note
      if (child.getAttribute('type') !== 'checkbox') continue;
      const box = doc.createElement('input');
      box.type = 'checkbox';
      box.disabled = true;
      if (child.hasAttribute('checked')) box.setAttribute('checked', '');
      target.appendChild(box);
      continue;
    }
    const clean = doc.createElement(tag.toLowerCase());
    const size = child.getAttribute('size');
    if (tag === 'FONT' && SIZES.has(size)) clean.setAttribute('size', size);
    if (tag === 'A') {
      const href = (child.getAttribute('href') ?? '').trim();
      if (SAFE_LINK.test(href)) {
        clean.setAttribute('href', href);
        clean.setAttribute('target', '_blank');
        clean.setAttribute('rel', 'noopener noreferrer');
      }
    }
    copyInto(clean, child, doc);
    target.appendChild(clean);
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

/** Markdown shown as cleaned note HTML. Single line breaks are kept, as people expect in a note. */
export function markdownToNoteHtml(markdown) {
  return cleanNoteHtml(marked.parse(String(markdown ?? ''), { gfm: true, breaks: true }));
}

/**
 * Formatted note HTML written as Markdown, for switching a note to Markdown. Bold, italic,
 * strikethrough, headings, lists, quotes, code and links carry over; underline stays as <u>, which
 * Markdown allows; text sizes have no Markdown form, so they're left out.
 */
export function noteHtmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(`<body>${cleanNoteHtml(html)}</body>`, 'text/html');
  const inline = (node) => [...node.childNodes].map(md).join('');
  const block = (text) => `\n${text.trim()}\n`;
  function md(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/([*_~`[\]#])/g, '\\$1');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName;
    const text = inline(node);
    switch (tag) {
      case 'B': case 'STRONG': return text.trim() ? `**${text}**` : text;
      case 'I': case 'EM': return text.trim() ? `*${text}*` : text;
      case 'S': case 'DEL': case 'STRIKE': return text.trim() ? `~~${text}~~` : text;
      case 'U': return `<u>${text}</u>`;
      case 'CODE': return node.parentNode?.tagName === 'PRE' ? node.textContent : `\`${node.textContent}\``;
      case 'PRE': return `\n\`\`\`\n${node.textContent.replace(/\n$/, '')}\n\`\`\`\n`;
      case 'A': return node.getAttribute('href') ? `[${text}](${node.getAttribute('href')})` : text;
      case 'BR': return '\n';
      case 'HR': return '\n---\n';
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        return block(`${'#'.repeat(Number(tag[1]))} ${text}`);
      case 'BLOCKQUOTE': return block(text.trim().split('\n').map((l) => `> ${l}`).join('\n'));
      case 'UL': case 'OL':
        return block(
          [...node.children]
            .filter((li) => li.tagName === 'LI')
            .map((li, i) => {
              const box = li.querySelector(':scope > input[type=checkbox]');
              const tick = box ? (box.hasAttribute('checked') ? '[x] ' : '[ ] ') : '';
              return `${tag === 'OL' ? `${i + 1}.` : '-'} ${tick}${inline(li).trim()}`;
            })
            .join('\n'),
        );
      case 'DIV': case 'P': return block(text);
      default: return text;   // font sizes, spans, table parts: their text only
    }
  }
  return inline(doc.body).replace(/\n{3,}/g, '\n\n').trim();
}
