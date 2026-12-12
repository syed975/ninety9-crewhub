// Assign picker (F27): a bottom sheet for one open part. Everyone who could take it, best fit
// first (assign_picker(), 0044): no clash, free at that time from Availability, skill fits,
// fewest jobs that week. Zuhayr: Assign (one tap; asks once if it clashes) or Offer.
// Huzaifa: Offer only (assign_ticket is owner only).
import { h } from '../lib/dom';
import { assignPicker, FREE_LABEL, FREE_TONE, runs, type PickRow } from '../lib/crewflow';
import { assignTicket } from '../lib/hubs';
import { offerTicket } from '../lib/shoots';
import { ask } from '../lib/ask';
import type { Ctx } from '../modules/types';
import '../styles/crewflow.css';

export interface PickFor { ticket_id: string; title: string; when?: string }

/** Open the sheet. Resolves after it closes. */
export async function openPicker(ctx: Ctx, t: PickFor): Promise<void> {
  const owner = ctx.me.role === 'owner';
  const list = h('div', { class: 'pk-list', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
  const close = h('button', { type: 'button', class: 'btn' }, 'Close') as HTMLButtonElement;
  const dlg = h('dialog', { class: 'sheet ask pk', 'aria-label': `Who for ${t.title}` },
    h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }),
      h('p', { class: 'pk-q' }, t.title),
      t.when ? h('p', { class: 'meta muted' }, t.when) : null,
      h('p', { class: 'meta muted' }, owner ? 'Best fit first. Assign puts them on it and tells them.' : 'Best fit first. They get the offer and can accept or decline.'),
      list,
      h('div', { class: 'stack mt10' }, close))) as HTMLDialogElement;
  let done: string | null = null;
  close.onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  const closed = new Promise<void>((res) => dlg.addEventListener('close', () => { dlg.remove(); if (done) ctx.refresh(done); res(); }));
  document.body.append(dlg);
  dlg.showModal();

  const rows = await assignPicker(t.ticket_id);
  list.removeAttribute('aria-busy');
  if (!rows) { list.replaceChildren(h('p', { class: 'empty' }, "The team didn't load. Close and try again.")); return closed; }
  if (!rows.length) { list.replaceChildren(h('p', { class: 'empty' }, 'Nobody on the team yet.')); return closed; }

  const first = (n: string) => n.split(' ')[0];
  const row = (p: PickRow, i: number) => {
    const msg = h('p', { class: 'msg' });
    const top = i === 0 && !p.clash && (p.free === 'free' || p.free === 'none');
    const tags = [
      top ? h('span', { class: 'chip ok' }, 'Best fit') : null,
      p.free !== 'none' ? h('span', { class: 'chip ' + FREE_TONE[p.free] }, p.free === 'partial' && p.hours.length ? `Free ${runs(p.hours)}` : FREE_LABEL[p.free]) : null,
      p.clash ? h('span', { class: 'chip dg' }, `Clashes with ${p.clash}`) : null,
      p.fit ? null : h('span', { class: 'chip' }, 'Not their usual work'),
      h('span', { class: 'chip' }, p.week_jobs ? `${p.week_jobs} ${p.week_jobs === 1 ? 'job' : 'jobs'} that week` : 'No jobs that week'),
      p.offered ? h('span', { class: 'chip in' }, 'Offered, waiting') : null,
    ];
    const run = async (btn: HTMLButtonElement, kind: 'assign' | 'offer') => {
      if (kind === 'assign' && p.clash && !(await ask(`${first(p.name)} is on ${p.clash} then.`, 'Assign anyway', 'They would be on two shoots at the same time.'))) return;
      btn.disabled = true;
      const err = kind === 'assign' ? (await assignTicket(t.ticket_id, p.person_id))[0] : await offerTicket(t.ticket_id, p.person_id);
      if (err) { btn.disabled = false; msg.className = 'msg err'; msg.textContent = err; return; }
      done = kind === 'assign' ? `Assigned to ${first(p.name)}. They get a notification and a Got it on Home.` : `Offered to ${first(p.name)}.`;
      dlg.close();
    };
    const btn = (label: string, kind: 'assign' | 'offer', cls: string) => {
      const b = h('button', { type: 'button', class: cls }, label) as HTMLButtonElement;
      b.onclick = () => void run(b, kind);
      return b;
    };
    const dot = h('span', { class: 'pk-dot', 'aria-hidden': 'true' });
    if (p.color && /^#[0-9a-f]{3,8}$/i.test(p.color)) dot.style.background = p.color; // CSSOM, not an inline attribute (CSP)
    return h('div', { class: 'pk-row' + (top ? ' top' : '') },
      dot,
      h('div', { class: 'pk-who' }, h('b', {}, p.name), h('div', { class: 'pk-tags' }, ...tags), msg),
      h('div', { class: 'pk-act' },
        owner ? btn('Assign', 'assign', top ? 'btn small primary' : 'btn small') : null,
        p.offered ? null : btn('Offer', 'offer', 'btn small')));
  };
  list.replaceChildren(...rows.map(row));
  return closed;
}
