// "Add to schedule?" (0052): Zuhayr's Home → Needs you rows for booking proposals, things that
// look booked (a Lead yes with a date, a Booking intake request, a Deal Desk line, a message)
// but have no shoot yet. Nothing here makes a shoot on its own:
//   Add to schedule   opens Finalize filled in from the row; Finalize makes the Notion Shoot
//   Not a shoot       hides it (Undo for 5 s)
//   Already booked    links it to the shoot that day (picks one if there are several)
import { h } from '../lib/dom';
import { decideProposal, type Proposal } from '../lib/remote';
import { ask } from '../lib/ask';
import { day as dayLabel } from '../lib/when';
import type { Ctx } from '../modules/types';

type Later = (ctx: Ctx, btn: HTMLElement, rowSel: string, msg: string, commit: () => Promise<string | null>) => void;
export interface BookRow { chip: [string, string]; title: string; detail: string; actions: HTMLElement[] }

const SOURCE_CHIP: Record<Proposal['source'], string> = { Lead: 'Lead', Intake: 'Intake', 'Deal Desk': 'Deal Desk', Messages: 'Message' };

function btn(label: string, run: (b: HTMLButtonElement) => void, cls = 'btn small'): HTMLElement {
  const b = h('button', { type: 'button', class: cls }) as HTMLButtonElement;
  b.textContent = label;
  b.onclick = () => run(b);
  return b;
}

export function proposalRows(list: Proposal[], ctx: Ctx, later: Later, today: string, reload: () => void): BookRow[] {
  const sel = '.nrow';
  return list.map((p) => {
    const when = [p.day ? dayLabel(p.day, today) : 'No date', p.start_time, p.place, p.kind].filter(Boolean).join(' · ');
    const said = p.quote ? `${p.who ? p.who + ': ' : ''}"${p.quote}"` : null;
    const add = btn('Add to schedule', (b) => {
      b.disabled = true;
      void import('./salesdesk').then((m) => m.finalizeProposal({ id: p.id, day: p.day, start: p.start_time, place: p.place, kind: p.kind,
        source: p.source, client: p.client, lead_id: p.lead_id }, reload)).finally(() => { b.disabled = false; });
    }, 'btn small primary');
    const not = btn('Not a shoot', (b) => { b.disabled = true; later(ctx, b, sel, `Not a shoot: ${p.client}.`, () => decideProposal(p.id, 'not_shoot')); });
    const booked = btn('Already booked', (b) => void alreadyBooked(ctx, p, b, later));
    const open = p.url ? h('a', { class: 'btn small', href: p.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open in Notion') : null;
    return {
      chip: [SOURCE_CHIP[p.source], p.source === 'Messages' ? 'wn' : 'in'],
      title: p.client,
      detail: [when, said].filter(Boolean).join(' · '),
      actions: [add, booked, not, open].filter((x): x is HTMLElement => !!x),
    };
  });
}

/** Link it to the shoot already on that day: one tap for one shoot, a pick for several. */
async function alreadyBooked(ctx: Ctx, p: Proposal, b: HTMLButtonElement, later: Later): Promise<void> {
  const shoots = p.shoots ?? [];
  if (shoots.length === 1) { b.disabled = true; later(ctx, b, '.nrow', `Linked to ${shoots[0].title}.`, () => decideProposal(p.id, 'booked', shoots[0].id)); return; }
  if (!shoots.length) {
    if (!(await ask(`No shoot on the schedule that day for ${p.client}.`, 'Mark booked anyway', 'It goes off this list. Add the shoot in Notion if it is real.'))) return;
    b.disabled = true;
    later(ctx, b, '.nrow', `Marked booked: ${p.client}.`, () => decideProposal(p.id, 'booked'));
    return;
  }
  const picked = await pickShoot(p, shoots);
  if (!picked) return;
  b.disabled = true;
  later(ctx, b, '.nrow', `Linked to ${picked.title}.`, () => decideProposal(p.id, 'booked', picked.id));
}

function pickShoot(p: Proposal, shoots: Proposal['shoots']): Promise<Proposal['shoots'][number] | null> {
  return new Promise((resolve) => {
    let out: Proposal['shoots'][number] | null = null;
    const dlg = h('dialog', { class: 'sheet ask', 'aria-label': `Which shoot is ${p.client}?` },
      h('div', { class: 'sheet-body' }, h('div', { class: 'grip', 'aria-hidden': 'true' }),
        h('p', { class: 'ask-q' }, `Which shoot is ${p.client}?`),
        h('div', { class: 'stack mt10' }, ...shoots.map((s) => btn([s.title, s.start_time].filter(Boolean).join(' · '), () => { out = s; dlg.close(); }, 'btn')),
          btn('Cancel', () => dlg.close(), 'btn ghost')))) as HTMLDialogElement;
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(out); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
