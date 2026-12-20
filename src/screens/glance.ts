// F68: "This week" at a glance for Zuhayr, on Home and on Remote. Answers four questions in four
// lines, each against last week: what we did (shoots, deliveries, deals won), what's in progress
// (open quotes, follow-ups, late edits), what it's worth (booked, collected, the month's goal)
// and how outreach went (researched, contacted, replied). Tap opens Stats for the detail.
// Data: stats_board({period:'week'}) (0069, ~100 ms since 0078), loaded after the screen draws.
// Owner only: the server sends money keys to the owner (and partner with partner_money) only.
import '../styles/glance.css';
import { h } from '../lib/dom';
import { icon } from '../lib/icons';
import { fetchStats, type StatsBoard, type StWindow } from '../lib/stats';
import type { Ctx } from '../modules/types';

const money = (n: number | undefined) => '$' + Math.round(n ?? 0).toLocaleString('en-US');
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function line(label: string, big: string, sub: string | null, tone = ''): HTMLElement {
  return h('div', { class: 'gw-row' + (tone ? ' ' + tone : '') },
    h('span', { class: 'gw-k' }, label),
    h('span', { class: 'gw-v' }, h('b', {}, big), sub ? h('span', { class: 'gw-sub' }, sub) : null));
}

function draw(b: StatsBoard): HTMLElement[] {
  const w: StWindow = b.w[b.w.length - 1];
  const was: StWindow | undefined = b.w[b.w.length - 2];
  const n = b.now;
  const did = [plural(w.shoots, 'shoot'), `${w.delivered} delivered`, plural(w.won, 'deal') + ' won'].join(' · ');
  const didWas = was ? `Last week ${was.shoots} · ${was.delivered} · ${was.won}` : null;
  const open = [plural(n.open_quotes.n, 'quote') + ' out' + (n.open_quotes.value ? ` (${money(n.open_quotes.value)})` : ''),
    `${n.followups.due + n.followups.overdue} follow-ups due`, n.edits_overdue ? `${n.edits_overdue} edits late` : null].filter(Boolean).join(' · ');
  const rows = [line('Done', did, didWas), line('In progress', open, n.no_crew_7d ? `${plural(n.no_crew_7d, 'shoot')} this week with no crew` : null, n.edits_overdue || n.followups.overdue ? 'warn' : '')];
  if (b.money && w.booked !== undefined) {
    // F70: the goal is the monthly one from Stats (goal_month, $12K on prod). now.goal / projected are
    // scaled to the period (a week), so they are labelled as the week's.
    const goal = b.goal_month ? ` · week on track for ${money(n.projected)} · goal ${money(b.goal_month)} a month` : '';
    // Zuhayr 12/20: pay owed to crew left Home with the Numbers card; it shows here when there is any.
    const owed = w.crew_owed ? ` · crew pay owed ${money(w.crew_owed)}` : '';
    rows.push(line('Value', `${money(w.booked)} booked · ${money(w.collected)} collected${owed}`, (was ? `Last week ${money(was.booked)} booked` : '') + goal));
  }
  rows.push(line('Outreach', `${w.researched} found · ${w.contacted} contacted · ${w.replied} replied`, was ? `Last week ${was.researched} · ${was.contacted} · ${was.replied}` : null));
  return rows;
}

/** The block; fills itself. */
export function weekGlance(ctx: Ctx): HTMLElement {
  const body = h('div', { class: 'gw-body', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
  const el = h('section', { class: 'gw', id: 'sec-week-glance' },
    h('button', { type: 'button', class: 'gw-h', onclick: (() => ctx.go('stats')) as EventListener, 'aria-label': 'Results this week. Open Stats.' },
      h('h2', { class: 'klbl' }, 'Results this week'), h('span', { class: 'gw-more' }, 'Stats', icon('chevron', 'chev'))),
    body);
  void fetchStats({ period: 'week' }).then(({ data, error }) => {
    body.removeAttribute('aria-busy');
    if (!data) { body.replaceChildren(h('p', { class: 'meta muted' }, error ?? "Didn't load. Pull down to try again.")); return; }
    body.replaceChildren(...draw(data));
  });
  return el;
}
