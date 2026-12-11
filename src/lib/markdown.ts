// A small, safe Markdown renderer for Resources. It builds DOM nodes (never innerHTML), so
// any HTML in the text shows as plain text. Supported, and nothing else:
//   # / ## / ### headings, "- " or "* " lists, "1. " numbered lists, **bold**,
//   [text](https://...) links (https, http, mailto, tel only), blank line = new paragraph.
import { h } from './dom';

const SAFE_URL = /^(https?:\/\/|mailto:|tel:)\S+$/i;

/** Inline: **bold** and [text](url). Everything else is text. */
export function inline(text: string): Node[] {
  const out: Node[] = [];
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    if (m[1] !== undefined) out.push(h('strong', {}, ...inline(m[1])));
    else if (SAFE_URL.test(m[3])) out.push(h('a', { href: m[3], target: '_blank', rel: 'noopener noreferrer' }, m[2]));
    else out.push(document.createTextNode(m[2])); // unsafe link (javascript: etc.): label only
    last = re.lastIndex;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

export function renderMarkdown(src: string): HTMLElement {
  const root = h('div', { class: 'md' });
  let list: HTMLElement | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) root.append(h('p', {}, ...inline(para.join(' '))));
    para = [];
  };
  for (const raw of src.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const head = /^(#{1,3})\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const num = /^\d+[.)]\s+(.*)$/.exec(line);
    if (!line) { flushPara(); list = null; continue; }
    if (head) {
      flushPara(); list = null;
      // h2 is the screen title, so # starts at h3.
      root.append(h('h' + (head[1].length + 2), {}, ...inline(head[2])));
    } else if (bullet || num) {
      flushPara();
      const tag = bullet ? 'ul' : 'ol';
      if (!list || list.tagName.toLowerCase() !== tag) { list = h(tag, {}); root.append(list); }
      list.append(h('li', {}, ...inline((bullet ?? num)![1])));
    } else {
      list = null;
      para.push(line);
    }
  }
  flushPara();
  return root;
}

/** Plain text of the Markdown, for search. */
export const plain = (src: string) => src.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*#]/g, ' ');
