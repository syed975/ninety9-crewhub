// F72: Zuhayr's "Needs you" (his focus list only) and the "Decided by agents" feed.
//   focusBlock()   numbered rows, title + detail, the list's "updated" time. One "Done" tick per row
//                  hides it on this phone for the session (lib/focus.ts), with Undo. No other buttons.
//   decidedFeed()  "Agent · time · one line", newest first. Tap a row to read the whole line.
//                  Info only: nothing here answers, approves or changes anything.
// Data: home_focus() (0086). The asks and decision cards themselves live on Remote → Sales.
import '../styles/focus.css';
import { h } from '../lib/dom';
import { hideFocus, openFocus, type Decided, type FocusData } from '../lib/focus';
import { undoable } from '../lib/undo';
import { ago, at, clock } from '../lib/when';

/** "Updated Today · 8:00 PM" from the list's own time, else the text BRAIN wrote. */
function updatedLine(d: FocusData): string | null {
  const f = d.focus;
  if (!f) return null;
  if (f.updated_at && !isNaN(Date.parse(f.updated_at))) return 'Updated ' + at(f.updated_at, true);
  return f.updated ? 'Updated ' + f.updated : null;
}

/**
 * The Needs you block. d undefined = still loading (skeleton rows); null = it didn't load.
 * onCount gets the number still showing after a Done tick (the header bell follows it).
 */
export function focusBlock(d: FocusData | null | undefined, onCount: (n: number) => void = () => {}): HTMLElement {
  const items = d ? openFocus(d) : [];
  const count = h('span', { class: 'chip dg' }, String(items.length));
  const head = h('div', { class: 'nhead' }, h('h2', { class: 'klbl' }, 'Needs you'), d && items.length ? count : null, h('span', { class: 'sp' }),
    d ? h('span', { class: 'faint fo-upd' }, updatedLine(d) ?? '') : null);
  const sec = h('section', { class: 'nblock fo', id: 'sec-needsyou' }, head);
  if (d === undefined) {
    sec.append(h('div', { class: 'nlist', 'aria-busy': 'true' }, h('div', { class: 'skel-block sk-row' }), h('div', { class: 'skel-block sk-row' })));
    return sec;
  }
  if (d === null) {
    sec.append(h('p', { class: 'ncaught muted' }, "Your list didn't load. Pull down to try again."));
    return sec;
  }
  const empty = () => h('p', { class: 'ncaught muted fo-empty' }, 'Nothing needs you. Agents have the rest.');
  if (!items.length) { sec.append(empty()); return sec; }
  const list = h('ol', { class: 'nlist fo-list' });
  const left = () => list.querySelectorAll('.fo-row:not([hidden])').length;
  for (const x of items) {
    const tick = h('button', { type: 'button', class: 'fo-tick', 'aria-label': `Done: ${x.title}` }) as HTMLButtonElement;
    const row = h('li', { class: 'fo-row' },
      h('span', { class: 'fo-n disp', 'aria-hidden': 'true' }, String(x.n)),
      h('div', { class: 'fo-t' }, h('b', {}, x.title), x.detail ? h('span', { class: 'faint' }, x.detail) : null),
      tick);
    tick.onclick = () => {
      tick.disabled = true;
      undoable('Done on this phone. BRAIN takes it off the list.', {
        apply: () => { row.hidden = true; hideFocus(x); after(); },
        revert: () => { row.hidden = false; tick.disabled = false; hideFocus(x, false); after(); },
        commit: async () => null, // nothing to send: the list is BRAIN's file
      });
    };
    list.append(row);
  }
  const after = () => {
    const n = left();
    count.textContent = String(n);
    count.hidden = !n;
    sec.querySelector('.fo-empty')?.remove();
    if (!n) sec.append(empty());
    onCount(n);
  };
  sec.append(list);
  return sec;
}

const BY: Record<Decided['by'], string> = { brain: '', agent: '', zuhayr: 'You', expired: 'Expired' };

/** The feed. list undefined = loading; null = didn't load. max rows shown before "Show all". */
export function decidedFeed(list: Decided[] | null | undefined, max = 5, id = 'sec-decided'): HTMLElement {
  const sec = h('section', { class: 'fo-feed', id, 'aria-label': 'Decided by agents' },
    h('div', { class: 'nhead' }, h('h2', { class: 'klbl' }, 'Decided by agents'), h('span', { class: 'sp' }), h('span', { class: 'faint' }, 'Last 48 hours')));
  if (list === undefined) {
    sec.append(h('div', { class: 'fo-flist', 'aria-busy': 'true' }, h('div', { class: 'skel-block sk-row' }), h('div', { class: 'skel-block sk-row' })));
    return sec;
  }
  if (list === null) { sec.append(h('p', { class: 'ncaught muted' }, "The feed didn't load. Pull down to try again.")); return sec; }
  if (!list.length) { sec.append(h('p', { class: 'ncaught muted' }, 'Nothing decided in the last 48 hours.')); return sec; }
  const row = (x: Decided) => {
    const b = h('button', { type: 'button', class: 'fo-item', 'aria-expanded': 'false', title: at(x.at) },
      h('span', { class: 'fo-meta' }, h('b', {}, x.agent), ' · ', h('time', { datetime: x.at }, Date.now() - Date.parse(x.at) < 864e5 ? clock(x.at) : ago(x.at)),
        BY[x.by] ? h('span', { class: 'chip fo-by' }, BY[x.by]) : null),
      h('span', { class: 'fo-line' }, x.text)) as HTMLButtonElement;
    b.onclick = () => { const open = !b.classList.contains('open'); b.classList.toggle('open', open); b.setAttribute('aria-expanded', String(open)); };
    return b;
  };
  const box = h('div', { class: 'fo-flist' }, ...list.slice(0, max).map(row));
  sec.append(box);
  if (list.length > max) {
    sec.append(h('button', { type: 'button', class: 'linkbtn nmore fo-all', onclick: ((e: Event) => {
      box.replaceChildren(...list.map(row)); (e.currentTarget as HTMLElement).remove();
    }) as EventListener }, `Show all (${list.length})`));
  }
  return sec;
}
