// F72: the asks that used to be on Zuhayr's Home, now under Remote → Sales, below Decisions.
// Same rows and buttons as before (feedneeds.ts, onboardasks.ts), same Undo; Zuhayr answers them
// himself. Agent asks that already show as a Decisions card (rep:<id>) are not listed twice.
//   Agent asks   feed_needs() (0054): tasks agents sent, "New agent: X", auto-booked shoots, Leads sync
//   Onboarding   onboarding_asks() (0049): each step a new crew member needs Zuhayr for
import '../styles/home.css';
import '../styles/crewflow.css';
import '../styles/agentasks.css';
import '../styles/focus.css';
import { h } from '../lib/dom';
import { feedNeeds } from '../lib/feed';
import { onboardingAsks } from '../lib/onboardasks';
import { undoable } from '../lib/undo';
import type { Ctx } from '../modules/types';
import { feedRows } from './feedneeds';
import { askRows } from './onboardasks';

type Row = { chip: [string, string]; title: string; detail: string; actions: HTMLElement[] };

/** Hide the row at once, Undo for 5 s, then make the call (like Home's later()). */
function later(_ctx: Ctx, btn: HTMLElement, rowSel: string, msg: string, commit: () => Promise<string | null>): void {
  const row = btn.closest<HTMLElement>(rowSel) ?? btn;
  undoable(msg, {
    apply: () => { row.hidden = true; },
    revert: () => { row.hidden = false; (btn as HTMLButtonElement).disabled = false; },
    commit,
  });
}

const rowEl = (r: Row) => h('div', { class: 'nrow wide' },
  h('span', { class: `chip ${r.chip[1]} nrow-chip` }, r.chip[0]),
  h('div', { class: 'nrow-t' }, h('b', {}, r.title), h('span', { class: 'faint' }, r.detail)),
  h('div', { class: 'nrow-a' }, ...r.actions));

function group(title: string, id: string, rows: Row[] | null): HTMLElement | null {
  if (rows && !rows.length) return null; // nothing waiting: no empty box
  return h('section', { class: 'ck-panel ra', id, 'aria-labelledby': id + '-h' },
    h('div', { class: 'ck-ph' }, h('h2', { id: id + '-h' }, title), rows ? h('span', { class: 'ck-tag warn' }, `${rows.length} open`) : null),
    rows ? h('div', { class: 'nlist' }, ...rows.map(rowEl)) : h('p', { class: 'empty' }, "These didn't load. Pull down to try again."));
}

/** The two groups; loads on its own after Remote draws. skip: Decisions keys already shown ("rep:<id>"). */
export function movedAsks(ctx: Ctx, skip: Set<string>): HTMLElement {
  const host = h('div', { class: 'ra-host', 'aria-busy': 'true' }, h('div', { class: 'ck-panel skel' }));
  void Promise.all([feedNeeds(), onboardingAsks()]).then(([feed, asks]) => {
    const f = feed === null ? null : feedRows(feed.filter((n) => !(n.type === 'task' && skip.has('rep:' + n.id))), ctx, later);
    const o = asks === null ? null : askRows(asks, ctx, later);
    host.setAttribute('aria-busy', 'false');
    host.replaceChildren(...[group('AGENT ASKS', 'ck-agentasks', f), group('ONBOARDING', 'ck-onboarding', o)].filter((x): x is HTMLElement => !!x));
  });
  return host;
}
