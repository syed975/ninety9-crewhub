// Zuhayr's Needs you rows from 0054 (feed_needs()): tasks agents sent to Slate (Done / Dismiss),
// "New agent: X" (Keep / Turn off), shoots auto-booked from a confirmed booking (Undo for 24
// hours, OK) and a Leads sync that failed (Sync now). Agent tasks also get Later (back in a day, F64). Each tap goes through Home's later(), so
// the row goes at once with a 5-second Undo before the call is made.
import { h } from '../lib/dom';
import { autoBookSeen, autoBookUndo, newAgentOk, reportSet, reportSnooze, type FeedNeed } from '../lib/feed';
import { remoteRun } from '../lib/remote';
import { toast } from '../lib/undo';
import { at } from '../lib/when';
import type { Ctx } from '../modules/types';

type Later = (ctx: Ctx, btn: HTMLElement, rowSel: string, msg: string, commit: () => Promise<string | null>) => void;
export interface FeedRow { rank: number; wide?: boolean; chip: [string, string]; title: string; detail: string; actions: HTMLElement[] }

function btn(label: string, run: (b: HTMLButtonElement) => void, cls = 'btn small'): HTMLElement {
  const b = h('button', { type: 'button', class: cls }) as HTMLButtonElement;
  b.textContent = label;
  b.onclick = () => { b.disabled = true; run(b); };
  return b;
}

/** F64: asks from agents (a task, or "New agent: X"). Home groups these into one "Agents need you (N)" card. */
export const isAgentAsk = (n: FeedNeed) => n.type === 'task' || n.type === 'agent';

export function feedRows(list: FeedNeed[], ctx: Ctx, later: Later): FeedRow[] {
  const sel = '.nrow';
  return list.map((n): FeedRow => {
    if (n.type === 'task') {
      const open = n.link && /^https:\/\//.test(n.link) ? h('a', { class: 'btn small', href: n.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open') : null;
      return { rank: 1.1, chip: ['Agent', 'in'], title: n.title, detail: n.detail,
        actions: [btn('Done', (b) => later(ctx, b, sel, `Done: ${n.title}`, () => reportSet(n.id, 'done')), 'btn small primary'),
          btn('Later', (b) => later(ctx, b, sel, `Back tomorrow: ${n.title}`, () => reportSnooze(n.id))),
          btn('Dismiss', (b) => later(ctx, b, sel, `Dismissed: ${n.title}`, () => reportSet(n.id, 'dismissed'))), ...(open ? [open] : [])] };
    }
    if (n.type === 'agent') {
      return { rank: 2.3, chip: ['New', 'in'], title: n.title, detail: n.detail,
        actions: [btn('Keep', (b) => later(ctx, b, sel, `Kept: ${n.title.replace(/^New agent: /, '')}`, () => newAgentOk(n.id, true)), 'btn small primary'),
          btn('Turn off', (b) => later(ctx, b, sel, `Turned off: ${n.title.replace(/^New agent: /, '')}`, () => newAgentOk(n.id, false)))] };
    }
    if (n.type === 'auto') {
      const until = n.undo_until ? `Undo until ${at(n.undo_until, true).toLowerCase()}` : 'Undo for 24 hours';
      return { rank: 0.6, wide: true, chip: ['Booked', 'ok'], title: n.title, detail: [n.detail, until].join(' · '),
        actions: [btn('OK', (b) => later(ctx, b, sel, 'OK. It stays on the schedule.', () => autoBookSeen(n.id)), 'btn small primary'),
          btn('Undo', (b) => later(ctx, b, sel, 'Taking it off the schedule.', () => autoBookUndo(n.id))),
          btn('Schedule', () => ctx.go('schedule'))] };
    }
    // leads: a sync error that isn't setup
    return { rank: 0.9, chip: ['Sync', 'dg'], title: n.title, detail: n.detail,
      actions: [btn('Sync now', async (b) => {
        const err = await remoteRun('leads');
        toast(err ?? 'Syncing leads. This row goes once it works.');
        if (err) b.disabled = false;
      }, 'btn small primary'), btn('Details', () => ctx.go('dash', 'sync'))] };
  });
}
