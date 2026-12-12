// Research (F43, 0059): how the research agents' leads turn out. Zuhayr sees it as Sales desk →
// Research; Huzaifa as its own screen (Office → Research), without money (no Lead cost).
//
// Top: best niche this month and dead niches (30+ leads, 0 replies), in plain words. Then the
// funnel (leads → contacted → replied → quoted → booked), leads added per agent per day for 14
// days (one small bar chart per agent, each bar has its day and count as a tooltip), and the
// same funnel by niche and by source. Window: last 30 or 90 days. Read-only.
import '../styles/research.css';
import { h } from '../lib/dom';
import { dayShort } from '../lib/when';
import { fetchResearch, pct, type Research, type RsRow } from '../lib/research';
import type { Ctx } from '../modules/types';

let days = 90; // kept while the app is open

const usd = (n: number | null | undefined) => (n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US'));
const SVG = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>, ...kids: Node[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}

/** The Research module (Huzaifa, or Zuhayr from the Office group). */
export async function researchScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role === 'crew') return h('p', { class: 'empty' }, 'Research is for Zuhayr and Huzaifa.');
  const root = h('div', { class: 'rs' }, h('h2', {}, 'Research'));
  root.append(researchView());
  return root;
}

/** The view itself: Sales desk's Research tab uses it too. Loads on its own. */
export function researchView(): HTMLElement {
  const box = h('div', { class: 'rs-view' });
  const load = async () => {
    box.replaceChildren(skeleton());
    const d = await fetchResearch(days);
    if (!d) {
      box.replaceChildren(h('p', { class: 'empty' }, "Research didn't load."),
        h('button', { type: 'button', class: 'btn small', onclick: (() => void load()) as EventListener }, 'Try again'));
      return;
    }
    box.replaceChildren(draw(d, (n) => { days = n; void load(); }));
  };
  void load();
  return box;
}

function skeleton(): HTMLElement {
  return h('div', { class: 'skel', 'aria-busy': 'true', 'aria-label': 'Loading' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
}

function draw(d: Research, setDays: (n: number) => void): HTMLElement {
  const pick = (n: number) => h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(d.days === n),
    onclick: (() => setDays(n)) as EventListener }, `${n} days`);
  const t = d.totals;
  return h('div', { class: 'rs-body' },
    h('div', { class: 'rs-lines' },
      h('p', { class: 'rs-line' + (d.best ? ' good' : '') }, d.best_line),
      h('p', { class: 'rs-line' + (d.dead.length ? ' bad' : '') }, d.dead_line)),
    h('div', { class: 'row-line rs-win' }, h('h3', {}, `Last ${d.days} days`), h('div', { class: 'fd-switch', role: 'group', 'aria-label': 'Window' }, pick(30), pick(90))),
    t.leads ? funnel(d) : h('p', { class: 'empty' }, `No leads in the last ${d.days} days yet. They show here once agents report leads to Slate or Notion Leads syncs.`),
    perDay(d),
    t.leads ? table('By niche', 'Niche', d.niches, d) : null,
    t.leads ? table('By source', 'Source', d.sources, d) : null,
    h('p', { class: 'meta muted' }, 'Niche and source come from Notion Leads (Industry, Source), else from the agent\'s lead report. Contacted = in Notion Leads as contacted or later. Replied = a reply tag, Stage 6+, or a deal.'));
}

function funnel(d: Research): HTMLElement {
  const t = d.totals;
  const tile = (label: string, n: number, of: string | null) => h('div', { class: 'rs-tile' },
    h('b', {}, String(n)), h('span', {}, label), of ? h('small', {}, of) : null);
  return h('section', { class: 'rs-funnel', 'aria-label': 'Funnel' },
    tile('Leads', t.leads, null),
    tile('Contacted', t.contacted, pct(t.contacted, t.leads)),
    tile('Replied', t.replied, pct(t.replied, t.leads)),
    tile('Quoted', t.quoted, pct(t.quoted, t.leads)),
    tile('Booked', t.booked, pct(t.booked, t.leads)),
    d.money ? h('p', { class: 'meta rs-cost' }, t.cost == null ? 'No Lead cost set on these leads.'
      : `Spent ${usd(t.cost)} on leads${t.booked ? ` · ${usd(t.cost / t.booked)} per booked lead` : ', none booked yet'}.`) : null);
}

// One small bar chart per agent: 14 bars, one hue (the count is the only measure), a <title>
// on each bar for the tooltip, and the total as text so nothing depends on reading the bars.
function perDay(d: Research): HTMLElement {
  const sec = h('section', { class: 'section rs-sec' }, h('h3', {}, 'Leads added per agent, last 14 days'));
  const rows = d.per_day.agents;
  if (!rows.length) return (sec.append(h('p', { class: 'empty' }, 'No lead reports from agents in the last 14 days.')), sec);
  const max = Math.max(1, ...rows.flatMap((r) => r.counts));
  const days = d.per_day.days;
  sec.append(h('ul', { class: 'rs-agents' }, ...rows.map((r) => {
    const bars = r.counts.map((n, i) => {
      const hgt = n ? Math.max(3, Math.round((n / max) * 36)) : 0;
      return svg('g', {}, svg('title', {}, document.createTextNode(`${dayShort(days[i])}: ${n} lead${n === 1 ? '' : 's'}`)),
        svg('rect', { x: i * 10, y: 0, width: 10, height: 40, class: 'hit' }),
        n ? svg('rect', { x: i * 10 + 1, y: 40 - hgt, width: 8, height: hgt, rx: 2, class: 'bar' }) : svg('rect', { x: i * 10 + 1, y: 39, width: 8, height: 1, class: 'zero' }));
    });
    const chart = svg('svg', { viewBox: '0 0 140 40', class: 'rs-spark', role: 'img',
      'aria-label': `${r.agent}: ${r.counts.join(', ')} leads a day, oldest first` }, ...bars);
    return h('li', { class: 'rs-agent' }, h('div', { class: 'rs-an' }, h('b', {}, r.agent), h('small', {}, `${r.total} in 14 days · ${r.counts[13]} today`)),
      chart as unknown as Node);
  })), h('p', { class: 'meta muted' }, `${dayShort(days[0])} to today. Tap a bar for its day.`));
  return sec;
}

function table(title: string, col: string, rows: RsRow[], d: Research): HTMLElement {
  const sec = h('section', { class: 'section rs-sec' }, h('h3', {}, title));
  if (!rows.length) return (sec.append(h('p', { class: 'empty' }, 'Nothing yet.')), sec);
  const cell = (n: number, of: number) => h('td', {}, String(n), n && of ? h('small', {}, pct(n, of)) : null);
  sec.append(h('div', { class: 'rs-tbl' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, col), h('th', {}, 'Leads'), h('th', {}, 'Contacted'), h('th', {}, 'Replied'), h('th', {}, 'Quoted'), h('th', {}, 'Booked'),
      d.money ? h('th', {}, 'Per booked') : null)),
    h('tbody', {}, ...rows.map((r) => h('tr', { class: r.leads >= 30 && !r.replied ? 'dead' : '' },
      h('th', { scope: 'row' }, r.name), h('td', {}, String(r.leads)), cell(r.contacted, r.leads), cell(r.replied, r.leads),
      cell(r.quoted, r.leads), cell(r.booked, r.leads),
      d.money ? h('td', {}, r.per_booked != null ? usd(r.per_booked) : r.cost != null ? `${usd(r.cost)} spent` : '—') : null))))));
  return sec;
}
