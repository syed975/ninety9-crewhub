// Sales: Deals (board by stage group, Zelle money, next moves with "Got it" when money lands),
// Leads (by phase with a filter, hottest first) and Pipeline (warm leads by heat stage and by
// source, hot list of open quotes). Lead and deal names open in Notion. All of it comes from
// the Notion Leads mirror (0034): until that has synced once, Sales says "Leads not connected
// yet" instead of zeros.
import { h } from '../../lib/dom';
import { ccDealPaid } from '../../lib/command';
import type { CcDeal, CcHot, CcLead } from '../../lib/command-types';
import { undoable } from '../../lib/undo';
import { dayShort } from '../../lib/when';
import { bars, card, chips, k$, list, none, part, section, skel, usd, waiting, type CC, type Env } from './parts';

// Lead stages 1..12 (Notion Leads "Stage"), for the line under a lead's name.
const STAGE = ['Lost', 'Identified', 'Signal', 'Strong signal', 'Contacted', 'Followed up', 'Replied', 'Interested', 'Wants a call', 'Call booked', 'Proposal sent', 'Agreed', 'Paying client'];

const GROUPS = ['Warm', 'Quoted', 'Closing', 'Booked'];
const PHASES = ['Cold', 'Warm', 'Hot', 'Closed'];
let phase = '';
// Deals marked "Got it" on this phone since the last load.
const gotIt = new Set<string>();

const nameLink = (name: string, url: string | null) => (url && /^https:\/\//.test(url)
  ? h('a', { class: 'cc-nm', href: url, target: '_blank', rel: 'noopener', title: name }, name)
  : h('b', { class: 'cc-nm', title: name }, name));

/** Four summary tiles (stage groups or phases), tinted per kind with Slate status colors. */
function tiles(items: { name: string; n: number; value: number }[], cls: (i: number) => string, valueText: (v: number) => string): HTMLElement {
  return h('div', { class: 'cc-tiles' }, ...items.map((x, i) => h('div', { class: 'cc-tile ' + cls(i) }, h('span', {}, x.name), h('b', {}, String(x.n)), h('small', {}, valueText(x.value)))));
}
const tone = (i: number) => ['in', 'wn', 'dg', 'ok'][i] ?? 'in';

function gotItBtn(env: Env, x: CcDeal): HTMLElement {
  if (gotIt.has(x.id) || x.got_it) return h('p', { class: 'meta ok-t' }, 'Sent to Deal Desk · marked paid on its next run');
  return h('button', { type: 'button', class: 'btn small primary', onclick: (() => undoable(`Got it: ${usd(x.owed)} from ${x.deal}`, {
    apply: () => { gotIt.add(x.id); env.redraw(); },
    revert: () => { gotIt.delete(x.id); env.redraw(); },
    // NOTHING_OWED: Deal Desk already marked it paid (or nothing is due).
    commit: async () => { const e = await ccDealPaid(x.id); return e && /NOTHING_OWED/.test(e) ? 'Nothing owed on this deal' : e; },
    after: (err) => { if (!err) void env.reload(); },
  })) as EventListener }, `Got it · ${usd(x.owed)}`);
}

function deals(d: CC, env: Env): HTMLElement {
  if (!env.ready) return part('deals', 'Deals', skel());
  if (!d.deals) return part('deals', 'Deals', waiting());
  const rows = [...d.deals].sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9') || b.value - a.value);
  const m = d.dealmoney;
  return part('deals', 'Deals',
    tiles(GROUPS.map((g) => { const x = m?.groups.find((y) => y.group === g); return { name: g, n: x?.deals ?? 0, value: x?.value ?? 0 }; }), tone, (v) => (v ? k$(v) : 'no value set')),
    m ? h('p', { class: 'meta' }, 'Zelle: ', h('b', { class: 'hx-glow' }, usd(m.open_value)), ' open in deposits and balances · ', h('b', { class: m.overdue ? 'late' : '' }, `${m.overdue} overdue`), ' · ', h('b', {}, usd(m.collected_week)), ' collected this week. Tap Got it when the money lands.') : null,
    card('Next moves · soonest due first', rows.length ? h('ul', { class: 'cc-rows' }, ...rows.map((x) => {
      const late = !!x.due && x.due < env.today;
      return h('li', { class: 'cc-deal g-' + x.group.toLowerCase() },
        h('span', { class: 'cc-dn' }, nameLink(x.deal, x.url), h('small', {}, [x.stage, x.owner, x.date ? 'event ' + dayShort(x.date) : '', x.crew ? 'crew ' + x.crew : ''].filter(Boolean).join(' · '))),
        h('span', { class: 'cc-dm' }, h('span', {}, x.move || '—'),
          x.pay_status ? h('small', { class: x.pay_late ? 'late' : /paid|full/i.test(x.pay_status) ? 'ok-t' : '' }, `Zelle · ${x.pay_status}${x.owed ? ' ' + usd(x.owed) : ''}${x.owed && x.pay_due ? ' by ' + dayShort(x.pay_due) : ''}${x.collected ? ' · got ' + usd(x.collected) : ''}`) : null,
          x.owed ? gotItBtn(env, x) : null),
        h('span', { class: 'cc-val' }, h('b', {}, x.value ? usd(x.value) : '—'), h('small', { class: late ? 'late' : '' }, x.due ? (late ? 'Overdue · ' : 'Due ') + dayShort(x.due) : 'No due date')));
    })) : none('No live deals.')));
}

function leads(d: CC, env: Env): HTMLElement {
  if (!env.ready) return part('leads', 'Leads', skel());
  if (!d.leads) return part('leads', 'Leads', waiting());
  const rows = [...d.leads].sort((a, b) => b.stage - a.stage || (a.follow_up ?? '9').localeCompare(b.follow_up ?? '9'));
  const shown = rows.filter((x) => !phase || x.phase === phase);
  const ph = d.ldphase ?? [];
  return part('leads', 'Leads',
    tiles(ph.map((x) => ({ name: x.phase, n: x.leads, value: x.value })), tone, (v) => (v ? k$(v) + ' quoted' : 'no quotes')),
    h('p', { class: 'meta' }, 'Cold = contacted, shown when a follow-up is due within a week. Warm = replied or wants a call. Hot = call booked, proposal sent or agreed. Closed = paying client.'),
    chips([{ v: '', label: 'All', n: rows.length }, ...['Hot', 'Warm', 'Cold', 'Closed'].map((p) => ({ v: p, label: p, n: rows.filter((x) => x.phase === p).length }))], phase, (v) => { phase = v; env.redraw(); }, 'Show phase'),
    shown.length ? h('ul', { class: 'cc-rows' }, ...shown.map((x: CcLead) => {
      const pi = PHASES.indexOf(x.phase);
      const late = x.overdue;
      return h('li', { class: 'cc-lead ' + tone(pi) },
        h('span', { class: 'cc-dn' }, nameLink(x.lead, x.url), h('small', {}, [`${x.stage} · ${STAGE[x.stage] ?? x.status ?? ''}`, x.source].filter(Boolean).join(' · '))),
        h('span', { class: 'cc-phase', role: 'img', 'aria-label': `${x.phase}, stage ${x.stage} of 12` },
          h('span', { class: 'cc-pbar' }, ...PHASES.map((_, j) => h('i', { class: j <= pi ? 'on ' + tone(j) : '' }))),
          h('span', { class: 'cc-plb' }, ...PHASES.map((p, j) => h('span', { class: j === pi ? 'cur' : '' }, p)))),
        h('span', { class: 'cc-val' }, h('b', {}, x.value ? usd(x.value) : '—'), h('small', { class: late ? 'late' : '' }, x.follow_up ? (late ? 'Overdue · ' : 'Follow up ') + dayShort(x.follow_up) : 'No follow-up set')));
    })) : none('No leads in this phase right now.'));
}

function pipeline(d: CC, env: Env): HTMLElement {
  const heat = card('Warm pipeline · heat', list(env, d.heat, 'No warm leads.', (r) => bars(r, (x) => x.name, [{ v: (x) => x.leads, cls: 'b1', name: '' }], String, 'Warm leads per heat stage')));
  const src = card('Warm leads · by source', list(env, d.sources, 'No warm leads.', (r) => bars(r, (x) => x.source, [{ v: (x) => x.leads, cls: 'b1', name: '' }], String, 'Warm leads by source')));
  const hot = card('Hot list · open quotes by value', list(env, d.hot, 'No open quotes.', (r: CcHot[]) => h('div', { class: 'hx-tbl' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Lead'), h('th', {}, 'Value'), h('th', {}, 'Source'), h('th', {}, 'Follow-up'))),
    h('tbody', {}, ...r.map((x) => h('tr', { class: x.overdue ? 'late' : '' },
      h('td', {}, x.url && /^https:\/\//.test(x.url) ? h('a', { href: x.url, target: '_blank', rel: 'noopener' }, x.lead) : x.lead), h('td', {}, x.value ? usd(x.value) : '—'), h('td', {}, x.source || '—'),
      h('td', {}, x.follow_up ? dayShort(x.follow_up) + (x.overdue ? ' · overdue' : '') : '—'))))))));
  return part('pipeline', 'Pipeline', h('div', { class: 'cc-two' }, heat, src), hot);
}

export function sales(d: CC, env: Env): HTMLElement {
  if (env.ready && d.at && !d.at.leads) {
    return section('sales', 'Sales', null, none('Leads not connected yet'),
      h('p', { class: 'meta' }, 'Deals, leads and the pipeline show here once the Notion Leads database is shared with the app and has synced.'));
  }
  return section('sales', 'Sales', null, deals(d, env), leads(d, env), pipeline(d, env));
}

/** Forget local "Got it" marks the server now has. */
export function settleDeals(d: CC): void {
  for (const id of gotIt) if ((d.deals ?? []).some((x) => x.id === id && (x.got_it || x.owed <= 0))) gotIt.delete(id);
}
