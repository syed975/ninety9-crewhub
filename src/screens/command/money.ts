// Money & team: revenue mix by retainer client, booked today, channels today, hours saved by
// the Claude team, then the team chats (last report) and open handoffs.
import { h } from '../../lib/dom';
import type { CcChannel, CcChat, CcHandoff, CcRetainer, CcSaved } from '../../lib/command-types';
import { ago, centralHour, dayShort } from '../../lib/when';
import { bars, card, k$, list, none, part, section, svg, usd, type CC, type Env } from './parts';
import { srcTip } from '../../lib/command';

/** The tile with its source as a tooltip (owner debug, 0059). */
const from = (el: HTMLElement, src: 'slate' | 'brain' | undefined, what: string) => { const t = srcTip(src, what); if (t) el.title = t; return el; };

function mix(d: CC, env: Env): HTMLElement {
  const ch = d.channels;
  const booked = ch ? ch.booked : null;
  const jobs = ch ? ch.bookings : null;
  const body = list(env, d.mix?.rows, 'No retainers yet.', (r: CcRetainer[]) => {
    const rows = r.filter((x) => x.monthly_now > 0).sort((a, b) => b.monthly_now - a.monthly_now);
    if (!rows.length) return none('No retainers yet.');
    const tot = rows.reduce((a, x) => a + x.monthly_now, 0) || 1;
    let x0 = 0;
    // One stacked bar, each client a step lighter (opacity classes o0..o4).
    const bar = svg('svg', { viewBox: '0 0 100 8', preserveAspectRatio: 'none', class: 'cc-mixbar', role: 'img', 'aria-label': 'Share of monthly recurring revenue by client' },
      ...rows.map((x, i) => { const w = (x.monthly_now / tot) * 100; const el = svg('rect', { x: x0 + 0.3, y: 0, width: Math.max(0.6, w - 0.6), height: 8, class: 'b1 o' + Math.min(i, 4) }); x0 += w; return el; }));
    return h('div', {}, bar as unknown as Node, h('ul', { class: 'cc-mix' }, ...rows.map((x, i) => h('li', {},
      svg('svg', { viewBox: '0 0 10 10', class: 'cc-sq', 'aria-hidden': 'true' }, svg('rect', { x: 0, y: 0, width: 10, height: 10, class: 'b1 o' + Math.min(i, 4) })) as unknown as Node,
      h('span', {}, x.client), h('b', {}, usd(x.monthly_now) + '/mo')))),
      d.mix && d.mix.jan !== d.mix.now ? h('p', { class: 'meta' }, `${usd(d.mix.now)}/mo now · ${usd(d.mix.jan)}/mo from January`) : null);
  });
  return from(card('Today · revenue mix',
    h('div', { class: 'cc-bigs' },
      h('div', {}, h('p', { class: 'hx-big hx-glow' }, booked === null ? '—' : usd(booked)), h('p', { class: 'meta' }, `booked today · ${jobs ?? '—'} jobs`)),
      h('div', {}, h('p', { class: 'hx-big' }, d.gauges && d.at?.leads ? k$(d.gauges.quotes.value) : '—'), h('p', { class: 'meta' }, d.at && !d.at.leads ? 'quoted · leads not connected yet' : 'quoted, waiting'))),
    body), d.src?.mix, `Revenue mix; booked today: ${d.src?.channels ?? '?'}`);
}

function channels(d: CC, env: Env): HTMLElement {
  return from(card(`Channels · ${d.channels?.day ? dayShort(d.channels.day) : 'today'}`, list(env, d.channels?.rows, 'No channel numbers today.', (r: CcChannel[]) => h('div', { class: 'hx-tbl' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Channel'), h('th', {}, 'Leads'), h('th', {}, 'Booked'), h('th', {}, '$'))),
    h('tbody', {}, ...r.map((x) => h('tr', {}, h('td', {}, x.channel), h('td', {}, String(x.leads)), h('td', {}, String(x.bookings)), h('td', {}, usd(x.booked))))))))), d.src?.channels, 'Channels');
}

function saved(d: CC, env: Env): HTMLElement {
  const s = d.saved;
  const big = (v: string, label: string, title?: string) => h('div', { title }, h('p', { class: 'hx-big' }, v), h('p', { class: 'meta' }, label));
  const body = list(env, s ? [s] : undefined, '', ([x]: CcSaved[]) => h('div', {},
    h('div', { class: 'cc-bigs four' },
      big(`${x.day_hours}h`, 'hours saved · latest day'),
      big(usd(x.day_high), 'labor value · latest day', `${usd(x.day_low)}–${usd(x.day_high)}`),
      big(usd(x.month_high), 'this month · daily work', `${usd(x.month_low)}–${usd(x.month_high)}`),
      big(usd(x.build_high), 'one-time builds', `${usd(x.build_low)}–${usd(x.build_high)}`)),
    x.work.length ? bars([...x.work].sort((a, b) => b.hours - a.hours), (w) => `${w.work} · ${w.units} ${w.unit} · ${w.owner}`, [{ v: (w) => w.hours, cls: 'b1', name: '' }], (n) => `${n}h`, 'Hours saved by task, latest day') : null,
    h('p', { class: 'meta' }, 'Estimate: logged output × minutes per item × $20–25/hr (outreach, ops) or $50–75/hr (builds). Big numbers show the high end.')));
  return from(card('Hours saved by the Claude team · what the same work would cost to hire', body), d.src?.saved, 'Hours saved');
}

function team(d: CC, env: Env): HTMLElement {
  const work = centralHour() >= 8 && centralHour() < 21;
  // Same rule as the old page: stopped, nothing logged, or quiet over 2 h in working hours.
  const state = (x: CcChat) => {
    const st = x.status ?? '';
    const hrs = x.last_at ? (Date.now() - Date.parse(x.last_at)) / 36e5 : null;
    if (/stopped/i.test(st) || hrs === null || (work && hrs > 2)) return ['dg', /stopped/i.test(st) ? 'Stopped' : 'Silent'];
    if (/waiting/i.test(st)) return ['wn', 'Waiting'];
    return ['ok', 'Running'];
  };
  const ho = d.handoffs;
  return h('div', {},
    card(`Team · last report${ho ? ` · ${ho.open} open handoffs · ${ho.overdue} overdue` : ''}`,
      list(env, d.team, 'No chats reporting.', (r: CcChat[]) => h('div', { class: 'cc-team' }, ...r.map((x) => {
        const [tone, word] = state(x);
        return h('div', { class: 'cc-chat', title: x.last_line ?? undefined }, h('b', {}, x.chat || x.role), h('span', { class: 'chip ' + tone }, word), h('small', {}, x.last_at ? ago(x.last_at) : 'silent today'));
      })))),
    // F72: handoffs to Zuhayr are asks; they're on Remote → Sales, not on Home.
    card('Open handoffs', list(env, ho?.list?.filter((x) => !/^(syed|zuhayr)$/i.test(x.to)), 'No open handoffs.', (r: CcHandoff[]) => h('ul', { class: 'cc-ho' }, ...[...r].sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9')).map((x) =>
      h('li', { class: x.overdue ? 'late' : '' }, h('span', {}, x.title), h('small', {}, `to ${x.to === 'Syed' ? 'Zuhayr' : x.to}${x.due ? ' · ' + dayShort(x.due) : ''}${x.overdue ? ' · overdue' : ''}`)))))));
}

export function money(d: CC, env: Env): HTMLElement {
  return section('money', 'Money & team', null,
    part('mny', 'Money', h('div', { class: 'cc-two' }, mix(d, env), channels(d, env)), saved(d, env)),
    part('teamsec', 'Team & chats', team(d, env)));
}
