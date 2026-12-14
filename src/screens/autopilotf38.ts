// Autopilot extras (F38, 0056), drawn into the Autopilot screen:
//   * reminder buttons: a stalled deal gets Nurture 14 days / Lost (10 s Undo before anything
//     is sent; the 5-minute sync then writes the Notion lead), an open ticket gets Open shoot +
//     Assign ▾.
//   * "Written to Notion": the Pay status / Nurture / Lost writes and the intake matches, with
//     their errors, so a failed write is visible here instead of in an AI chat's log.
import '../styles/aitocode.css';
import { h } from '../lib/dom';
import { ago } from '../lib/when';
import { undoable } from '../lib/undo';
import { openLink } from '../lib/deeplink';
import { openShoot } from '../lib/shootlink';
import { stalledDecide, type ApMore, type ApRef } from '../lib/autopilot';
import { assignControl } from './assignmenu';
import type { Ctx } from '../modules/types';

/** Extra buttons for one reminder row, or null when it has none. */
export function reminderActions(ref: ApRef | undefined, more: ApMore | null, ctx: Ctx, row: HTMLElement): HTMLElement | null {
  if (!ref) return null;
  if (ref.kind === 'ticket_open') {
    const open = h('button', { type: 'button', class: 'btn small' }, 'Open shoot') as HTMLButtonElement;
    open.onclick = () => {
      if (ref.shoot_id) openShoot(ctx, ref.shoot_id, 'autopilot');
      else openLink(ctx, `?tab=jobs&ticket=${ref.lead_id}`, 'autopilot');
    };
    return h('div', { class: 'actions mt8 a2c-acts' }, open, assignControl(ctx, { ticket: ref.ticket_id ?? ref.lead_id, title: ref.ticket_title ?? 'Open ticket' }));
  }
  if (ref.kind === 'stalled') {
    if (!more?.stalled_on) return h('p', { class: 'meta muted' }, 'Nurture / Lost is off in Autopilot.');
    const pick = (choice: 'nurture' | 'lost', msg: string) => () => undoable(msg, {
      apply: () => { row.hidden = true; },
      revert: () => { row.hidden = false; },
      commit: () => stalledDecide(ref.id, choice),
      after: (err) => { if (!err) ctx.refresh(); },
    }, 10000);
    const deal = row.dataset.deal ?? 'This deal';
    return h('div', { class: 'actions mt8 a2c-acts' },
      h('button', { type: 'button', class: 'btn small', onclick: pick('nurture', `${deal}: nurture 14 days. Notion updates in about 5 min.`) as EventListener }, 'Nurture 14 days'),
      h('button', { type: 'button', class: 'btn small ghost', onclick: pick('lost', `${deal}: marked Lost. Notion updates in about 5 min.`) as EventListener }, 'Lost'));
  }
  return null;
}

const KIND: Record<string, string> = { pay_status: 'Pay status', nurture: 'Nurture', lost: 'Lost' };

/** What Slate wrote (or tried to write) to Notion. Empty → a short line. */
export function writesSection(more: ApMore | null): HTMLElement {
  const sec = h('section', { class: 'section ap-sec', id: 'sec-written' }, h('h3', {}, 'Written to Notion'));
  if (!more) return (sec.append(h('p', { class: 'empty' }, "This list didn't load.")), sec);
  const rows = [
    ...more.writes.map((w) => ({ at: w.created_at, title: `${w.deal ?? 'A lead'}: ${KIND[w.kind] ?? w.kind}${w.to ? ' → ' + w.to : ''}`,
      state: state(w.notion_at, w.error, w.tries, w.skipped) })),
    ...more.intake.filter((m) => m.how).map((m) => ({ at: m.matched_at, title: `Intake ${m.name}: Reviewed (matched by ${m.how})`,
      state: state(m.notion_at, m.error, m.tries, m.skipped) })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20);
  if (!rows.length) return (sec.append(h('p', { class: 'empty' }, 'Nothing yet. Pay status, Nurture / Lost and intake matches show here.')), sec);
  sec.append(h('ul', { class: 'a2c-list' }, ...rows.map((r) => h('li', { class: 'a2c-row' },
    h('div', { class: 'row-line' }, h('span', {}, r.title), h('span', { class: 'chip ' + r.state[1] }, r.state[0])),
    r.state[2] ? h('p', { class: r.state[1] === 'dg' ? 'meta ap-err' : 'meta muted' }, r.state[2]) : null,
    h('p', { class: 'meta muted' }, ago(r.at))))));
  return sec;
}

function state(done: string | null, error: string | null, tries: number, skipped: string | null): [string, string, string | null] {
  if (done) return ['Done', 'ok', null];
  if (skipped) return ['Not sent', 'wn', skipped];
  if (error) return [tries >= 3 ? 'Stopped' : 'Trying again', 'dg', error];
  return ['Waiting', 'in', null];
}
