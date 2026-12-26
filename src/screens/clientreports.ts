// Owner only, on Deliveries: the monthly client report drafts (0089, lib/clientreport.ts).
// Same card as the delivery messages: Copy puts the text on the clipboard; Sent / Skip take it
// off the list (5 s Undo). Draws hidden and shows up only when there are drafts.
import { h } from '../lib/dom';
import { markReport, readyReports, type ClientReport } from '../lib/clientreport';
import { OFFLINE } from '../lib/mega';
import { monthYear } from '../lib/when';
import { toast, undoable } from '../lib/undo';

export function clientReports(): HTMLElement {
  const box = h('section', { class: 'section dv-sec dv-msgs', id: 'sec-dvreport', hidden: true });

  const card = (r: ClientReport) => {
    const label = r.client + ', ' + monthYear(r.month);
    const text = h('textarea', { class: 'dv-msg-text', rows: '10', readonly: true, 'aria-label': 'Monthly report for ' + label }) as HTMLTextAreaElement;
    text.value = r.body;
    const copy = h('button', { type: 'button', class: 'btn small', onclick: (async (ev: Event) => {
      const b = ev.currentTarget as HTMLButtonElement;
      try { await navigator.clipboard.writeText(r.body); b.textContent = 'Copied'; }
      catch { text.select(); toast('Select the text and copy it.'); }
    }) as EventListener }, 'Copy');
    const done = (state: 'sent' | 'skip', msg: string) => h('button', { type: 'button', class: 'btn small ghost', onclick: (() => {
      if (!navigator.onLine) { toast(OFFLINE); return; }
      undoable(msg, {
        apply: () => { art.hidden = true; count(); },
        revert: () => { art.hidden = false; count(); },
        commit: () => markReport(r, state),
      });
    }) as EventListener }, state === 'sent' ? 'Sent' : 'Skip');
    const art = h('article', { class: 'job dv-card', 'aria-label': label },
      h('div', { class: 'row-line' }, h('b', {}, r.client), h('span', { class: 'chip' }, monthYear(r.month))),
      h('div', { class: 'meta muted' }, `${r.shoots} ${r.shoots === 1 ? 'shoot' : 'shoots'}, ${r.delivered} delivered`),
      text,
      h('div', { class: 'actions mt8' }, copy, done('sent', 'Marked sent.'), done('skip', 'Skipped.')));
    return art;
  };

  const n = h('em', { class: 'dv-n' }, '0');
  const list = h('div', { class: 'list' });
  const count = () => {
    const left = [...list.children].filter((c) => !(c as HTMLElement).hidden).length;
    n.textContent = String(left);
    box.hidden = left === 0;
  };
  box.append(h('h3', {}, 'Monthly client reports', n),
    h('p', { class: 'meta muted' }, 'Last month for each monthly client. Check it, then send it yourself. Slate sends nothing.'), list);

  void readyReports().then((rows) => {
    if (!rows?.length) return;
    list.append(...rows.map(card));
    count();
  });
  return box;
}
