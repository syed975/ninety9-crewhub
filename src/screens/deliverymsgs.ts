// Owner only, on Deliveries: the ready delivery messages (0088, lib/deliverymsg.ts).
// Copy puts the text on the clipboard; Sent / Skip take it off the list (5 s Undo).
// Draws empty first and fills in when the list is back, so Deliveries isn't held up.
import { h } from '../lib/dom';
import { markMessage, readyMessages, type DeliveryMsg } from '../lib/deliverymsg';
import { OFFLINE } from '../lib/mega';
import { ago } from '../lib/when';
import { toast, undoable } from '../lib/undo';

export function deliveryMessages(): HTMLElement {
  const box = h('section', { class: 'section dv-sec dv-msgs', id: 'sec-dvmsg', hidden: true });

  const card = (m: DeliveryMsg) => {
    const text = h('textarea', { class: 'dv-msg-text', rows: '8', readonly: true, 'aria-label': 'Delivery message for ' + m.title }) as HTMLTextAreaElement;
    text.value = m.body;
    const copy = h('button', { type: 'button', class: 'btn small', onclick: (async (ev: Event) => {
      const b = ev.currentTarget as HTMLButtonElement;
      try { await navigator.clipboard.writeText(m.body); b.textContent = 'Copied'; }
      catch { text.select(); toast('Select the text and copy it.'); }
    }) as EventListener }, 'Copy');
    const done = (state: 'sent' | 'skip', label: string) => h('button', { type: 'button', class: 'btn small ghost', onclick: (() => {
      if (!navigator.onLine) { toast(OFFLINE); return; }
      undoable(label, {
        apply: () => { art.hidden = true; count(); },
        revert: () => { art.hidden = false; count(); },
        commit: () => markMessage(m.shoot_id, state),
      });
    }) as EventListener }, state === 'sent' ? 'Sent' : 'Skip');
    const art = h('article', { class: 'job dv-card', 'aria-label': m.title },
      h('div', { class: 'row-line' }, h('b', {}, m.title), h('span', { class: 'chip' }, 'Delivered ' + ago(m.created_at))),
      m.client ? h('div', { class: 'meta muted' }, m.client) : null,
      m.has_gallery ? null : h('p', { class: 'meta mega-err' }, 'No gallery link yet: put it in place of [gallery link].'),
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
  box.append(h('h3', {}, 'Delivery messages', n),
    h('p', { class: 'meta muted' }, 'Ready to send to the client. Slate sends nothing.'), list);

  void readyMessages().then((rows) => {
    if (!rows?.length) return;
    list.append(...rows.map(card));
    count();
  });
  return box;
}
