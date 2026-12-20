// Stats (F58, 0069): every number Zuhayr tracks on one page. Period switch at the top (week, month,
// quarter, year, or a custom range, Central time); every number shows its change against the period
// before and an 8-period sparkline. Three sections: Money (gauge against the goal, collected, owed,
// crew pay, profit, retainers, rates), Sales (funnel, win rate, quotes, follow-ups, clients) and Work
// (shoots, grey tickets, delivery, crew). Huzaifa gets Sales and Work only, unless partner_money.
// Tapping a number opens the screen with the list behind it, when there is one.
import '../styles/stats.css';
import { h } from '../lib/dom';
import { ago, dayShort } from '../lib/when';
import { toast } from '../lib/undo';
import { fetchStats, saveGoal, type Period, type PeriodKind, type StatsBoard, type StFunnelRow, type StValueRow, type StWindow } from '../lib/stats';
import { arc, arcPoint, change, frac, pct, spark, usd, usdShort } from '../lib/statsmath';
import type { Ctx } from '../modules/types';

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>, ...kids: Node[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}

// Kept while the app is open.
let period: Period = { period: 'month' };

const KINDS: [PeriodKind, string][] = [['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year'], ['custom', 'Custom']];
const num = (n: number | null | undefined, unit = '') => (n == null ? '—' : Math.round(n).toLocaleString('en-US') + unit);

export async function statsScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role === 'crew') return h('p', { class: 'empty' }, 'Stats are for Zuhayr and Huzaifa.');
  const root = h('div', { class: 'sx' });
  const body = h('div', { class: 'sx-body' });
  const head = h('div', { class: 'sx-head' });
  root.append(head, body);

  // Tabs we can open from here (the person's own nav), so a tap never lands on a screen they can't see.
  const open = new Set<string>();
  const nav = ctx.nav?.();
  if (nav) for (const t of [...nav.bar, ...nav.more.flatMap((g) => g.tabs)]) open.add(t.key);
  const go = (key: string | undefined) => (key && (!nav || open.has(key)) ? () => ctx.go(key) : undefined);

  const load = async () => {
    drawHead();
    body.replaceChildren(skeleton());
    const { data, error } = await fetchStats(period);
    if (!data) {
      body.replaceChildren(h('div', { class: 'empty-state' }, h('p', { class: 'empty' }, error ?? "Stats didn't load."),
        h('button', { type: 'button', class: 'btn small', onclick: (() => void load()) as EventListener }, 'Try again')));
      return;
    }
    drawHead(data);
    body.replaceChildren(draw(data, go, ctx, () => void load()));
  };

  function drawHead(d?: StatsBoard): void {
    const pick = (k: PeriodKind, label: string) => h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(period.period === k),
      onclick: (() => {
        if (k === 'custom') { period = { period: 'custom', from: period.from ?? d?.from, to: period.to ?? d?.to }; drawHead(d); return; }
        period = { period: k }; void load();
      }) as EventListener }, label);
    const custom = period.period === 'custom' ? customRange(d) : null;
    head.replaceChildren(
      h('div', { class: 'sx-title' }, h('p', { class: 'meta' }, d ? rangeLabel(d) : 'Loading…')),
      h('div', { class: 'sx-switch', role: 'group', 'aria-label': 'Period' }, ...KINDS.map(([k, l]) => pick(k, l))));
    if (custom) head.append(custom);
  }

  function customRange(d?: StatsBoard): HTMLElement {
    const from = h('input', { type: 'date', value: period.from ?? d?.from ?? '', 'aria-label': 'From' }) as HTMLInputElement;
    const to = h('input', { type: 'date', value: period.to ?? d?.to ?? '', 'aria-label': 'To' }) as HTMLInputElement;
    return h('form', { class: 'sx-custom', onsubmit: ((e: Event) => {
      e.preventDefault();
      if (!from.value || !to.value || to.value < from.value) { toast('Pick a start date before the end date.'); return; }
      period = { period: 'custom', from: from.value, to: to.value };
      void load();
    }) as EventListener }, h('label', {}, 'From', from), h('label', {}, 'To', to), h('button', { type: 'submit', class: 'btn small' }, 'Show'));
  }

  void load();
  return root;
}

function skeleton(): HTMLElement {
  return h('div', { class: 'skel', 'aria-busy': 'true', 'aria-label': 'Loading' }, ...Array.from({ length: 5 }, () => h('div', { class: 'skel-row' })));
}

/** "Dec 1 – Dec 31 · against Nov 1 – Nov 30". */
function rangeLabel(d: StatsBoard): string {
  const span = (a: string, b: string) => (a === b ? dayShort(a) : `${dayShort(a)} – ${dayShort(b)}`);
  const p = d.w[6];
  return `${span(d.from, d.to)}, ${d.to.slice(0, 4)} · changes against ${span(p.from, p.to)}`;
}

type Go = (key: string | undefined) => (() => void) | undefined;

// ------------------------------------------------------------------ pieces

/** One number: label, value, change against last period, sparkline. A button when it opens a screen. */
function tile(o: { label: string; value: string; sub?: string | null; now?: number | null; prev?: number | null; points?: boolean;
  series?: (number | null | undefined)[]; good?: 'up' | 'down'; tap?: () => void; hint?: string }): HTMLElement {
  const c = change(o.now, o.prev, o.points);
  const tone = c.dir === 'up' || c.dir === 'down' ? (o.good ? (c.dir === o.good ? ' good' : ' bad') : '') : '';
  const kids = [
    h('span', { class: 'sx-k' }, o.label),
    h('b', { class: 'sx-v' }, o.value),
    c.text ? h('span', { class: 'sx-chg ' + c.dir + tone }, c.text) : null,
    o.sub ? h('span', { class: 'sx-sub' }, o.sub) : null,
    o.series ? sparkline(o.series, o.label) : null,
  ];
  const label = `${o.label}: ${o.value}${c.text ? ', ' + c.text.replace('▲', 'up').replace('▼', 'down') + ' against last period' : ''}${o.sub ? ', ' + o.sub : ''}`;
  return o.tap
    ? h('button', { type: 'button', class: 'sx-tile tap', title: o.hint, 'aria-label': label, onclick: o.tap as EventListener }, ...kids)
    : h('div', { class: 'sx-tile', title: o.hint, role: 'group', 'aria-label': label }, ...kids);
}

function sparkline(values: (number | null | undefined)[], label: string): Node {
  return svg('svg', { viewBox: '0 0 80 24', class: 'sx-spark', role: 'img', preserveAspectRatio: 'none',
    'aria-label': `${label}, last 8 periods: ${values.map((v) => (v == null ? 0 : Math.round(v))).join(', ')}` },
  svg('polyline', { points: spark(values), class: 'line' }));
}

function section(id: string, title: string, ...kids: (Node | null)[]): HTMLElement {
  return h('section', { class: 'sx-sec', id: 'sec-' + id, 'aria-labelledby': 'sx-' + id }, h('h3', { id: 'sx-' + id }, title), ...kids);
}

function card(title: string, ...kids: (Node | null)[]): HTMLElement {
  return h('div', { class: 'sx-card' }, h('h4', {}, title), ...kids);
}

/** Bars for a by-service / by-source list (one hue; the amount is also written out). */
function bars(rows: StValueRow[] | undefined, empty: string): HTMLElement {
  if (!rows || !rows.length) return h('p', { class: 'empty' }, empty);
  const max = Math.max(1, ...rows.map((r) => r.value));
  return h('ul', { class: 'sx-bars' }, ...rows.map((r) => h('li', {},
    h('span', { class: 'n' }, r.name), h('b', {}, usd(r.value)), h('small', {}, `${r.jobs} ${r.jobs === 1 ? 'job' : 'jobs'}`),
    svg('svg', { viewBox: '0 0 100 6', preserveAspectRatio: 'none', class: 'sx-bar', 'aria-hidden': 'true' },
      svg('rect', { x: 0, y: 0, width: 100, height: 6, rx: 3, class: 'track' }),
      svg('rect', { x: 0, y: 0, width: Math.max(1, (r.value / max) * 100), height: 6, rx: 3, class: 'fill' })))));
}

// ------------------------------------------------------------------ the page

function draw(d: StatsBoard, go: Go, ctx: Ctx, reload: () => void): HTMLElement {
  const c = d.w[7];
  const p = d.w[6];
  const s = <K extends keyof StWindow>(k: K) => d.w.map((x) => x[k] as number | null | undefined);
  return h('div', { class: 'sx-page' },
    d.money ? money(d, c, p, s, go, ctx, reload) : h('p', { class: 'meta sx-nomoney' }, 'Money numbers show here when Zuhayr turns on money for you in Settings.'),
    sales(d, c, p, s, go),
    work(d, c, p, s, go));
}

type Series = <K extends keyof StWindow>(k: K) => (number | null | undefined)[];

function money(d: StatsBoard, c: StWindow, p: StWindow, s: Series, go: Go, ctx: Ctx, reload: () => void): HTMLElement {
  const n = d.now;
  const o = n.outstanding;
  const goal = n.goal ?? 0;
  const disc = c.avg_quote && c.avg_won ? pct(c.avg_quote - c.avg_won, c.avg_quote) : null;
  return section('money', 'Money',
    h('div', { class: 'sx-top' }, gauge(d, goal, ctx, reload),
      h('div', { class: 'sx-grid' },
        tile({ label: 'Collected', value: usd(c.collected), now: c.collected, prev: p.collected, series: s('collected'), good: 'up', tap: go('pipeline'),
          sub: c.collected ? null : 'No paid invoices yet' }),
        tile({ label: 'Booked', value: usd(c.booked), now: c.booked, prev: p.booked, series: s('booked'), good: 'up', tap: go('pipeline'),
          sub: `${c.won} won` }),
        tile({ label: 'Gross profit', value: usd(c.profit), now: c.profit, prev: p.profit, series: s('profit'), good: 'up',
          sub: c.margin == null ? 'No revenue yet' : `${c.margin}% margin`, hint: 'Collected minus crew pay and lead costs' }),
        tile({ label: 'Retainers', value: usd(c.mrr) + '/mo', now: c.mrr, prev: p.mrr, series: s('mrr'), good: 'up', tap: go('autopilot'),
          sub: c.retainers ? `${c.retainers} active` : 'No retainers yet' }))),
    h('div', { class: 'sx-grid four' },
      tile({ label: 'Outstanding', value: usd(o?.total), sub: o?.count ? `${o.count} unpaid` : 'Nobody owes us', tap: go('remote') }),
      tile({ label: 'Crew pay owed', value: usd(c.crew_owed), now: c.crew_owed, prev: p.crew_owed, series: s('crew_owed'), good: 'down', tap: go('payroll'),
        sub: `${usd(c.crew_paid)} paid` }),
      tile({ label: 'Average job', value: usd(c.avg_job), now: c.avg_job, prev: p.avg_job, series: s('avg_job'), good: 'up', sub: c.won ? null : 'No jobs won yet' }),
      tile({ label: 'Effective rate', value: c.rate == null ? '—' : usd(c.rate) + '/hr', now: c.rate, prev: p.rate, series: s('rate'), good: 'up',
        sub: c.hours ? `${num(c.hours)} hours logged` : 'No hours logged', hint: 'Collected ÷ logged shoot and edit hours', tap: go('hours') }),
      tile({ label: 'Crew cost per job', value: usd(c.job_cost), now: c.job_cost, prev: p.job_cost, series: s('job_cost'), good: 'down',
        sub: `${c.shoots} ${c.shoots === 1 ? 'shoot' : 'shoots'} done` }),
      tile({ label: 'Lead costs', value: usd(c.lead_cost), now: c.lead_cost, prev: p.lead_cost, series: s('lead_cost'), good: 'down', tap: go('research') }),
      tile({ label: 'Avg quote vs won', value: `${usdShort(c.avg_quote)} / ${usdShort(c.avg_won)}`,
        sub: disc == null ? 'Not enough quotes yet' : disc > 0 ? `${disc}% under the quote` : 'Won at the quote or above', tap: go('quote') }),
      tile({ label: 'Open quotes', value: usd(n.open_quotes.value), sub: `${n.open_quotes.n} waiting`, tap: go('pipeline') })),
    h('div', { class: 'sx-cards' },
      card('Who owes us', aging(d)),
      card('Booked by service', bars(d.lists.by_service, 'No jobs won this period.')),
      card('Booked by source', bars(d.lists.by_source, 'No jobs won this period.')),
      card('Rate by service vs price list', rates(d))));
}

/** The revenue gauge: collected as the arc, booked and projected as ticks, against the goal for this period. */
function gauge(d: StatsBoard, goal: number, ctx: Ctx, reload: () => void): HTMLElement {
  const c = d.w[7];
  const proj = d.now.projected ?? 0;
  // The arc runs to the goal, or further when booked or projected pass it (the goal gets its own tick).
  const top = Math.max(goal, c.booked ?? 0, proj, c.collected ?? 0, 1);
  const tick = (v: number, cls: string, r1 = 41, r2 = 57) => {
    const f = frac(v, top);
    const [x1, y1] = arcPoint(f, 60, 60, r1);
    const [x2, y2] = arcPoint(f, 60, 60, r2);
    return svg('line', { x1, y1, x2, y2, class: 'tick ' + cls });
  };
  const f = frac(c.collected, top);
  const g = svg('svg', { viewBox: '0 0 120 66', class: 'sx-gauge', role: 'img',
    'aria-label': `Collected ${usd(c.collected)} of a ${usd(goal)} goal (the red tick). Booked ${usd(c.booked)}, projected ${usd(proj)}.` },
  svg('path', { d: arc(1), class: 'track' }),
  f > 0 ? svg('path', { d: arc(f), class: 'fill' }) : svg('g', {}),
  tick(c.booked ?? 0, 'booked'), tick(proj, 'proj'), tick(goal, 'goal', 36, 60));
  const label = d.kind === 'month' ? 'this month' : d.kind === 'week' ? 'this week' : d.kind === 'quarter' ? 'this quarter' : d.kind === 'year' ? 'this year' : 'for these dates';
  const left = goal - (c.collected ?? 0);
  return h('div', { class: 'sx-gcard' },
    h('h4', {}, `Revenue ${label}`),
    g as unknown as Node,
    h('p', { class: 'sx-gbig' }, usd(c.collected), h('small', {}, ` of ${usd(goal)}`)),
    h('p', { class: 'meta' }, left <= 0 ? 'Goal hit.' : `${usd(left)} to go`),
    h('ul', { class: 'sx-legend' },
      h('li', { class: 'coll' }, h('span', {}, 'Collected'), h('b', {}, usd(c.collected))),
      h('li', { class: 'booked' }, h('span', {}, 'Booked'), h('b', {}, usd(c.booked))),
      h('li', { class: 'proj', title: 'Booked + retainers due + open quotes × win rate' }, h('span', {}, 'Projected'), h('b', {}, usd(proj))),
      h('li', { class: 'goal' }, h('span', {}, 'Goal'), h('b', {}, usd(goal)))),
    h('p', { class: 'meta' }, `Projected = booked + ${usd(d.now.retainers_due)} retainers + open quotes × ${d.now.win_rate_180 ?? 0}% win rate (180 days).`),
    goalLine(d, ctx, reload));
}

/** "Goal $12,000 a month · Change" (owner), with an inline form. */
function goalLine(d: StatsBoard, ctx: Ctx, reload: () => void): HTMLElement {
  const box = h('div', { class: 'sx-goal' });
  const show = () => {
    box.replaceChildren(h('span', {}, `Goal ${usd(d.goal_month)} a month`));
    if (ctx.me.role === 'owner') box.append(h('button', { type: 'button', class: 'linkbtn', onclick: edit as EventListener }, 'Change'));
  };
  const edit = () => {
    const input = h('input', { type: 'number', inputmode: 'numeric', min: '100', step: '100', value: String(d.goal_month ?? 12000), 'aria-label': 'Monthly goal in dollars' }) as HTMLInputElement;
    const form = h('form', { class: 'sx-goalform', onsubmit: (async (e: Event) => {
      e.preventDefault();
      const err = await saveGoal(Number(input.value));
      if (err) { toast(err); return; }
      toast('Goal saved.');
      reload();
    }) as EventListener }, h('span', {}, '$'), input, h('button', { type: 'submit', class: 'btn small' }, 'Save'),
    h('button', { type: 'button', class: 'linkbtn', onclick: show as EventListener }, 'Cancel'));
    box.replaceChildren(form);
    input.focus();
  };
  show();
  return box;
}

function aging(d: StatsBoard): HTMLElement {
  const o = d.now.outstanding;
  if (!o || !o.count) return h('p', { class: 'empty' }, 'Nobody owes us right now.');
  const b = (label: string, v: number, cls: string) => h('div', { class: 'sx-age ' + cls }, h('span', {}, label), h('b', {}, usd(v)));
  return h('div', {},
    h('div', { class: 'sx-ages' }, b('0–30 days', o.a30, 'a30'), b('31–60', o.a60, 'a60'), b('60+', o.a90, 'a90')),
    h('ul', { class: 'sx-rows' }, ...o.rows.map((r) => h('li', {}, h('span', { class: 'n' }, r.client),
      h('small', {}, [r.pay_status, r.pay_due ? `due ${dayShort(r.pay_due)}` : null, r.late ? `${r.late} ${r.late === 1 ? 'day' : 'days'} late` : null].filter(Boolean).join(' · ')), h('b', {}, usd(r.owed))))));
}

function rates(d: StatsBoard): HTMLElement {
  const r = d.lists.rate_service ?? [];
  if (!r.length) return h('p', { class: 'empty' }, 'No finished shoots with a deal value and hours this period.');
  return h('div', { class: 'sx-tbl' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Service'), h('th', {}, 'Jobs'), h('th', {}, 'Hours'), h('th', {}, 'Got'), h('th', {}, 'List'))),
    h('tbody', {}, ...r.map((x) => h('tr', {},
      h('th', { scope: 'row' }, x.name), h('td', {}, String(x.jobs)), h('td', {}, num(x.hours)),
      h('td', { class: x.rate != null && x.list != null && x.rate < x.list ? 'low' : '' }, x.rate == null ? 'No hours' : usd(x.rate) + '/hr'),
      h('td', {}, x.list == null ? '—' : usd(x.list) + '/hr'))))));
}

function sales(d: StatsBoard, c: StWindow, p: StWindow, s: Series, go: Go): HTMLElement {
  const n = d.now;
  return section('sales', 'Sales',
    funnel(c, p, go),
    h('div', { class: 'sx-grid four' },
      tile({ label: 'Win rate', value: num(c.win_rate, '%'), now: c.win_rate, prev: p.win_rate, points: true, series: s('win_rate'), good: 'up',
        sub: `${c.won} won · ${c.lost} lost`, tap: go('pipeline') }),
      tile({ label: 'Quote to close', value: c.close_days == null ? '—' : `${c.close_days} days`, now: c.close_days, prev: p.close_days, series: s('close_days'), good: 'down',
        sub: c.close_days == null ? 'No quoted deals won yet' : null }),
      tile({ label: 'Reply rate', value: num(c.reply_rate, '%'), now: c.reply_rate, prev: p.reply_rate, points: true, series: s('reply_rate'), good: 'up',
        sub: `${c.replied} of ${c.contacted} contacted`, tap: go('research') }),
      tile({ label: 'Follow-ups', value: String(n.followups.overdue), sub: `overdue · ${n.followups.due} due today`, tap: go('pipeline') }),
      tile({ label: 'Won', value: String(c.won), now: c.won, prev: p.won, series: s('won'), good: 'up',
        sub: d.money ? usd(c.won_value) : null, tap: go('pipeline') }),
      tile({ label: 'Lost', value: String(c.lost), now: c.lost, prev: p.lost, series: s('lost'), good: 'down',
        sub: d.money ? usd(c.lost_value) : null, tap: go('pipeline') }),
      tile({ label: 'Quotes sent', value: String(c.quoted), now: c.quoted, prev: p.quoted, series: s('quoted'), good: 'up',
        sub: `${n.open_quotes.n} still open` }),
      tile({ label: 'Repeat clients', value: num(c.repeat_pct, '%'), now: c.repeat_pct, prev: p.repeat_pct, points: true, series: s('repeat_pct'), good: 'up',
        sub: c.won_clients ? `${c.repeat_clients} of ${c.won_clients} clients` : 'No clients won yet' })),
    h('div', { class: 'sx-cards' },
      card('By agent', funnelTable(d.lists.agents, 'Agent', 'No leads came in this period.')),
      card('By channel', funnelTable(d.lists.channels, 'Channel', 'No leads came in this period.')),
      d.money ? card('Top clients', top(d.lists.top_clients)) : null,
      card('Lost reasons', d.lists.lost_reasons.length
        ? h('ul', { class: 'sx-rows' }, ...d.lists.lost_reasons.map((r) => h('li', {}, h('span', { class: 'n' }, r.reason), h('b', {}, String(r.n)))))
        : h('p', { class: 'empty' }, c.lost ? 'No lost reasons written down. Add "[LOST] why" to the lead notes.' : 'No deals lost this period.'))));
}

/** Leads that came in this period and how far they got. */
function funnel(c: StWindow, p: StWindow, go: Go): HTMLElement {
  const steps: [string, number, number, number][] = [
    ['Researched', c.researched, p.researched, c.researched], ['Contacted', c.contacted, p.contacted, c.researched],
    ['Replied', c.replied, p.replied, c.contacted], ['Quoted', c.q_cohort, p.q_cohort, c.replied], ['Won', c.won_cohort, p.won_cohort, c.q_cohort]];
  const max = Math.max(1, c.researched);
  const tap = go('research');
  const body = h('ol', { class: 'sx-funnel' }, ...steps.map(([label, v, pv, of], i) => {
    const ch = change(v, pv);
    return h('li', {},
      h('span', { class: 'n' }, label),
      svg('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none', class: 'sx-bar', 'aria-hidden': 'true' },
        svg('rect', { x: 0, y: 0, width: 100, height: 10, rx: 3, class: 'track' }),
        svg('rect', { x: 0, y: 0, width: Math.max(v ? 1 : 0, (v / max) * 100), height: 10, rx: 3, class: 'fill' })) as unknown as Node,
      h('b', {}, String(v)),
      h('small', {}, i === 0 ? '' : pct(v, of) == null ? '—' : `${pct(v, of)}%`),
      h('small', { class: 'sx-chg ' + ch.dir }, ch.text));
  }));
  return h('div', { class: 'sx-card sx-fcard' },
    h('div', { class: 'row-line' }, h('h4', {}, 'Funnel'), tap ? h('button', { type: 'button', class: 'linkbtn', onclick: tap as EventListener }, 'Research') : null),
    c.researched ? body : h('p', { class: 'empty' }, 'No leads came in this period.'),
    h('p', { class: 'meta' }, 'Leads that came in this period and how far they got. Each % is of the step before.'));
}

function funnelTable(rows: StFunnelRow[], col: string, empty: string): HTMLElement {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  const cell = (v: number, of: number) => h('td', {}, String(v), v && of ? h('small', {}, `${pct(v, of)}%`) : null);
  return h('div', { class: 'sx-tbl' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, col), h('th', {}, 'Leads'), h('th', {}, 'Contacted'), h('th', {}, 'Replied'), h('th', {}, 'Quoted'), h('th', {}, 'Won'))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.name), h('td', {}, String(r.researched)),
      cell(r.contacted, r.researched), cell(r.replied, r.contacted), cell(r.quoted, r.replied), cell(r.won, r.quoted))))));
}

function top(rows: StValueRow[] | undefined): HTMLElement {
  if (!rows || !rows.length) return h('p', { class: 'empty' }, 'No jobs won this period.');
  return h('ol', { class: 'sx-rows sx-top5' }, ...rows.map((r) => h('li', {}, h('span', { class: 'n' }, r.name),
    h('small', {}, `${r.jobs} ${r.jobs === 1 ? 'job' : 'jobs'}${r.repeat ? ' · repeat' : ''}`), h('b', {}, usd(r.value)))));
}

function work(d: StatsBoard, c: StWindow, p: StWindow, s: Series, go: Go): HTMLElement {
  const n = d.now;
  return section('work', 'Work',
    h('div', { class: 'sx-grid four' },
      tile({ label: 'Shoots done', value: String(c.shoots), now: c.shoots, prev: p.shoots, series: s('shoots'), good: 'up', tap: go('schedule') }),
      tile({ label: 'Shoots coming up', value: String(n.upcoming), sub: `${n.next7} in the next 7 days`, tap: go('schedule') }),
      tile({ label: 'No crew yet', value: String(n.no_crew_7d), sub: n.no_crew_7d ? 'shoots in the next 7 days' : 'Every shoot this week has crew', tap: go('schedule') }),
      tile({ label: 'Not confirmed', value: String(n.grey.n), sub: n.grey.oldest_at ? `oldest ${ago(n.grey.oldest_at)}` : 'Nothing waiting', tap: go('schedule') }),
      tile({ label: 'On-time delivery', value: num(c.on_time, '%'), now: c.on_time, prev: p.on_time, points: true, series: s('on_time'), good: 'up',
        sub: c.with_due ? `${c.delivered} delivered` : 'No delivered edits with a due date', tap: go('edits') }),
      tile({ label: 'Shoot to delivery', value: c.s2d == null ? '—' : `${c.s2d} days`, now: c.s2d, prev: p.s2d, series: s('s2d'), good: 'down',
        sub: c.s2d == null ? 'No delivered edits from a shoot' : 'average', tap: go('deliv') }),
      tile({ label: 'Edits overdue', value: String(n.edits_overdue), sub: n.edits_overdue ? 'past their due date' : 'None late', tap: go('edits') }),
      tile({ label: 'Hours logged', value: num(c.hours), now: c.hours, prev: p.hours, series: s('hours'), tap: go('hours') })),
    card('Crew this period', crew(d, go)));
}

function crew(d: StatsBoard, go: Go): HTMLElement {
  const rows = d.lists.crew;
  if (!rows.length) return h('p', { class: 'empty' }, 'No crew yet.');
  const max = Math.max(1, ...rows.map((r) => r.hours));
  const tap = go('teamhub');
  return h('ul', { class: 'sx-bars' }, ...rows.map((r) => h('li', {},
    h('span', { class: 'n' }, r.name), h('b', {}, `${num(r.hours)} h`), h('small', {}, `${r.shifts} ${r.shifts === 1 ? 'shoot' : 'shoots'}`),
    svg('svg', { viewBox: '0 0 100 6', preserveAspectRatio: 'none', class: 'sx-bar', 'aria-hidden': 'true' },
      svg('rect', { x: 0, y: 0, width: 100, height: 6, rx: 3, class: 'track' }),
      svg('rect', { x: 0, y: 0, width: Math.max(r.hours ? 1 : 0, (r.hours / max) * 100), height: 6, rx: 3, class: 'fill' })))),
  tap ? h('li', { class: 'more' }, h('button', { type: 'button', class: 'linkbtn', onclick: tap as EventListener }, 'Open Team')) : null);
}
