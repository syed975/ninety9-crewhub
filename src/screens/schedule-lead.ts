// Schedule views for Zuhayr and Huzaifa only (crew keep Agenda / Week / Month):
//   Master  this month or next as a grid, everyone in their crew color. Confirmed shoots solid,
//           Quoted ones dashed, a person on two overlapping timed shoots marked double-booked.
//   Lanes   the next 14 days, one row per person. Tap a name chip to dim everyone else.
//   Load    the next 7 days (shoots a day, clashes) and booked vs quoted hours per person.
// Rows come from schedule_lanes() (0029) and crew_workload() (0009). Hours only, never prices.
// Colors are drawn as SVG fill/stroke attributes: the site's CSP blocks inline styles.
import { h } from '../lib/dom';
import { workload, type Workload } from '../lib/hub';
import { addDays, centralToday, longDay, scheduleLanes, type LaneRow } from '../lib/shoots';
import { openShoot } from '../lib/shootlink';
import type { Ctx } from '../modules/types';
import '../styles/lanes.css';
import { shootStatus } from '../lib/status';

const INQUIRY = shootStatus('tentative'); // Notion Tentative (quoted), same word everywhere

export type LeadView = 'master' | 'lanes' | 'load';

const SVG = 'http://www.w3.org/2000/svg';
const NOBODY = 'currentColor'; // no color set: the token color from CSS (.ev-bg, .sw)
// Kept while the app is open.
let monthOffset = 0;      // Master: 0 = this month, 1 = next month
let masterPick = '';      // Master: the day whose shoots are listed under the grid
let laneOnly = '';        // Lanes: person id (or "none") shown alone, '' = everyone

const safe = (c: string | null | undefined) => (c && /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(c.trim()) ? c.trim() : NOBODY);
const key = (r: LaneRow) => r.person_id ?? 'none';
const who = (r: LaneRow) => r.name ?? 'Needs crew';
const quoted = (r: LaneRow) => r.status === 'tentative';
const firstName = (n: string) => n.split(' ')[0];
const monday = (d: string) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const weekend = (d: string) => [0, 6].includes(new Date(d + 'T12:00:00').getDay());
const shortTime = (t: string | null) => (t ? t.replace(/\s+/g, '').replace(/:00/, '').toLowerCase() : '');

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

// The color behind an event: solid tint + bar (confirmed) or a dashed outline (quoted).
function evBack(color: string, isQuoted: boolean): SVGSVGElement {
  const svg = svgEl('svg', { class: 'ev-bg', 'aria-hidden': 'true', preserveAspectRatio: 'none', viewBox: '0 0 100 10' }) as SVGSVGElement;
  if (isQuoted) {
    svg.append(svgEl('rect', { x: 0, y: 0, width: 100, height: 10, fill: 'none', stroke: color, 'stroke-width': 1.5,
      'stroke-dasharray': '4 3', 'vector-effect': 'non-scaling-stroke' }));
  } else {
    svg.append(svgEl('rect', { x: 0, y: 0, width: 100, height: 10, fill: color, 'fill-opacity': .24 }));
    svg.append(svgEl('rect', { x: 0, y: 0, width: 3, height: 10, fill: color }));
  }
  return svg;
}

/** A small swatch (8 x 22 bar, or a square) in a person's color. */
function bar(color: string, square = false): SVGSVGElement {
  const svg = svgEl('svg', { class: square ? 'sw sq' : 'sw', 'aria-hidden': 'true', viewBox: square ? '0 0 10 10' : '0 0 8 22' }) as SVGSVGElement;
  svg.append(svgEl('rect', { x: 0, y: 0, width: square ? 10 : 8, height: square ? 10 : 22, fill: color }));
  return svg;
}

const tip = (r: LaneRow) => [who(r) + ': ' + r.title, r.start_time, r.place, quoted(r) ? INQUIRY : 'Confirmed',
  r.est_hours ? r.est_hours + 'h' : null, r.clash ? 'Double-booked' : null].filter(Boolean).join(' · ');

// One event. A button where it's big enough to tap (Lanes); a span inside a day button (Master).
function ev(r: LaneRow, open: (id: string) => void, tag: 'button' | 'span'): HTMLElement {
  const cls = 'ev' + (quoted(r) ? ' q' : '') + (r.clash ? ' x' : '');
  const label = (r.clash ? '! ' : '') + (shortTime(r.start_time) ? shortTime(r.start_time) + ' ' : '') + r.title;
  const el = h(tag, { class: cls, title: tip(r), 'data-p': key(r), ...(tag === 'button' ? { type: 'button', 'aria-label': tip(r) } : {}) },
    evBack(safe(r.color), quoted(r)), h('span', { class: 'ev-t' }, label));
  if (tag === 'button') el.addEventListener('click', () => open(r.shoot_id));
  // Master on a laptop: the event inside a day opens its shoot; on a phone the tap picks the day.
  else el.addEventListener('click', (e) => {
    if (!window.matchMedia('(min-width: 601px)').matches) return;
    e.stopPropagation(); open(r.shoot_id);
  });
  return el;
}

function key3(): HTMLElement {
  const sw = (isQuoted: boolean, clash: boolean) => h('span', { class: 'ev key-ev' + (isQuoted ? ' q' : '') + (clash ? ' x' : '') }, evBack(NOBODY, isQuoted));
  return h('p', { class: 'lane-key' },
    h('span', {}, sw(false, false), 'Confirmed'), h('span', {}, sw(true, false), INQUIRY), h('span', {}, sw(false, true), 'Double-booked'));
}

const failed = () => h('p', { class: 'empty' }, "The schedule didn't load. Pull down to try again.");

export async function leadView(ctx: Ctx, view: LeadView, root: HTMLElement): Promise<void> {
  const open = (id: string) => openShoot(ctx, id, 'schedule');
  const today = centralToday();
  if (view === 'master') return master(ctx, root, today, open);
  const [rows, people] = await Promise.all([scheduleLanes(today, addDays(today, 13)), workload(14)]);
  if (rows === null) { root.append(failed()); return; }
  if (view === 'lanes') lanes(root, today, rows, people, open);
  else load(root, today, rows, people, open);
}

// ---------------------------------------------------------------- Master

async function master(ctx: Ctx, root: HTMLElement, today: string, open: (id: string) => void): Promise<void> {
  const m = new Date(today.slice(0, 8) + '01T12:00:00');
  m.setMonth(m.getMonth() + monthOffset);
  const first = iso(m);
  const from = iso(monday(first)), to = addDays(from, 41);
  if (!masterPick || masterPick.slice(0, 7) !== first.slice(0, 7)) masterPick = monthOffset ? first : today;
  const heading = m.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  root.append(h('div', { class: 'sched-nav lane-nav' },
    ...[[0, 'This month'], [1, 'Next month']].map(([n, label]) => h('button', { type: 'button', class: 'btn small',
      'aria-pressed': String(monthOffset === n), onclick: (() => { monthOffset = n as number; masterPick = ''; ctx.refresh(); }) as EventListener }, label as string)),
    h('b', {}, heading)));

  const rows = await scheduleLanes(from, to);
  if (rows === null) { root.append(failed()); return; }
  const byDay = new Map<string, LaneRow[]>();
  for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const MAX = 4;
  const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  const grid = h('div', { class: 'mcal', role: 'grid', 'aria-label': heading },
    ...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => h('div', { class: 'cal-head', 'aria-hidden': 'true' }, d)),
    ...days.map((d) => {
      const list = byDay.get(d) ?? [];
      const clashes = list.filter((r) => r.clash).length;
      const cls = ['mc', d === today ? 'today' : '', d === masterPick ? 'picked' : '', d.slice(0, 7) !== first.slice(0, 7) ? 'other' : '', weekend(d) ? 'we' : ''].filter(Boolean).join(' ');
      const cell = h('button', { type: 'button', class: cls, 'aria-pressed': String(d === masterPick),
        'aria-label': `${longDay(d)}, ${list.length} booked${clashes ? `, ${clashes} double-booked` : ''}`,
        onclick: (() => { masterPick = d; ctx.refresh(); }) as EventListener },
      h('span', { class: 'cal-n' }, String(Number(d.slice(8)))),
      ...list.slice(0, MAX).map((r) => ev(r, open, 'span')),
      list.length > MAX ? h('span', { class: 'more', title: list.slice(MAX).map((r) => who(r) + ': ' + r.title).join('\n') }, `+${list.length - MAX} more`) : null);
      return cell;
    }));
  root.append(h('div', { class: 'hx-p lane-panel' }, grid, key3()));

  // The picked day as full rows (on a phone the cells are too small to tap one shoot).
  const dayList = byDay.get(masterPick) ?? [];
  root.append(h('section', { class: 'section mt10', id: 'sec-day' }, h('h3', {}, longDay(masterPick)),
    dayList.length ? h('div', { class: 'list' }, ...dayList.map((r) => personRow(r, open))) : h('p', { class: 'empty' }, 'No shoots this day.')));
}

function personRow(r: LaneRow, open: (id: string) => void): HTMLElement {
  return h('button', { type: 'button', class: 'row tap', onclick: (() => open(r.shoot_id)) as EventListener },
    h('span', { class: 'when' }, r.start_time || 'All day'),
    h('span', { class: 'grow' }, h('b', {}, r.title),
      h('span', { class: 'meta block' }, bar(safe(r.color), true), ' ', [who(r), r.place, r.est_hours ? r.est_hours + 'h' : null].filter(Boolean).join(' · '))),
    h('span', { class: 'chip' + (r.clash || !r.person_id ? ' on' : '') }, r.clash ? 'Double-booked' : quoted(r) ? INQUIRY : 'Confirmed'));
}

// ---------------------------------------------------------------- Lanes

interface Lane { id: string; name: string; color: string }

function laneList(rows: LaneRow[], people: Workload[]): Lane[] {
  const out: Lane[] = people.map((p) => ({ id: p.person_id, name: p.name, color: safe(p.color) }));
  for (const r of rows) {
    if (r.person_id && !out.some((l) => l.id === r.person_id)) out.push({ id: r.person_id, name: who(r), color: safe(r.color) });
  }
  if (rows.some((r) => !r.person_id)) out.push({ id: 'none', name: 'Needs crew', color: NOBODY });
  return out;
}

function lanes(root: HTMLElement, today: string, rows: LaneRow[], people: Workload[], open: (id: string) => void): void {
  const list = laneList(rows, people);
  if (!list.length) { root.append(h('p', { class: 'empty' }, 'No one to show.')); return; }
  if (laneOnly && !list.some((l) => l.id === laneOnly)) laneOnly = '';
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i));
  const count = (id: string) => rows.filter((r) => !id || key(r) === id).length;

  // Dim everyone but the picked person without a reload.
  const panel = h('div', { class: 'hx-p lane-panel' });
  const apply = () => {
    panel.querySelectorAll<HTMLElement>('[data-p]').forEach((el) => el.classList.toggle('dim', !!laneOnly && el.dataset.p !== laneOnly));
    panel.querySelectorAll<HTMLElement>('.lane-chips .hx-chip').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.pick ?? '') === laneOnly)));
  };
  const chip = (id: string, name: string, color: string) => {
    const b = h('button', { type: 'button', class: 'hx-chip', 'data-pick': id, 'aria-pressed': 'false',
      onclick: (() => { laneOnly = laneOnly === id ? '' : id; apply(); }) as EventListener },
    bar(color, true), h('span', {}, name), h('small', {}, String(count(id))));
    return b;
  };
  panel.append(h('div', { class: 'lane-chips', role: 'group', 'aria-label': 'Show one person' },
    chip('', 'All', 'currentColor'), ...list.map((l) => chip(l.id, firstName(l.name), l.color))));

  const grid = h('div', { class: 'lanes', role: 'table', 'aria-label': 'Crew calendars, next 14 days' },
    h('div', { class: 'ln-head', role: 'columnheader' }, ''),
    ...days.map((d, i) => h('div', { class: 'lh' + (i === 0 ? ' t' : '') + (weekend(d) ? ' we' : ''), role: 'columnheader' },
      i === 0 ? 'Today' : new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' }))));
  for (const l of list) {
    const mine = rows.filter((r) => key(r) === l.id);
    grid.append(h('button', { type: 'button', class: 'ln', 'data-p': l.id, role: 'rowheader',
      onclick: (() => { laneOnly = laneOnly === l.id ? '' : l.id; apply(); }) as EventListener },
    bar(l.color), h('span', {}, l.name)));
    for (const [i, d] of days.entries()) {
      grid.append(h('div', { class: 'lc' + (i === 0 ? ' t' : '') + (weekend(d) ? ' we' : ''), role: 'cell' },
        ...mine.filter((r) => r.day === d).map((r) => ev(r, open, 'button'))));
    }
  }
  panel.append(h('div', { class: 'lanes-w' }, grid), key3());
  if (!rows.length) panel.append(h('p', { class: 'empty' }, 'No shoots in the next 14 days.'));
  root.append(panel);
  apply();
}

// ---------------------------------------------------------------- Load

function load(root: HTMLElement, today: string, rows: LaneRow[], people: Workload[], open: (id: string) => void): void {
  // Next 7 days: one line per shoot (not per person), a load bar per day.
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const shoots = new Map<string, LaneRow & { anyClash: boolean }>();
  for (const r of rows) {
    if (!days.includes(r.day)) continue;
    const s = shoots.get(r.shoot_id);
    if (s) s.anyClash ||= r.clash; else shoots.set(r.shoot_id, { ...r, anyClash: r.clash });
  }
  const week = [...shoots.values()];
  const perDay = (d: string) => week.filter((s) => s.day === d);
  const most = Math.max(1, ...days.map((d) => perDay(d).length));
  const clashes = week.filter((s) => s.anyClash).length;
  root.append(h('section', { class: 'hx-p lane-panel', id: 'sec-week' },
    h('h3', { class: 'hx-l' }, 'Next 7 days · ', h('b', {}, String(week.length)), ' shoots · ',
      h('b', {}, String(week.filter((s) => !quoted(s)).length)), ' confirmed · ', h('b', { class: 'hx-glow' }, String(clashes)), ' clashes'),
    h('div', { class: 'wk' }, ...days.map((d, i) => {
      const list = perDay(d);
      const loadBar = svgEl('svg', { class: 'wk-load', viewBox: '0 0 100 4', preserveAspectRatio: 'none', role: 'img',
        'aria-label': `${list.length} of ${most}` });
      loadBar.append(svgEl('rect', { x: 0, y: 0, width: 100, height: 4, class: 'wk-track' }),
        svgEl('rect', { x: 0, y: 0, width: Math.round(100 * list.length / most), height: 4, class: 'wk-fill' }));
      const dt = new Date(d + 'T12:00:00');
      return h('div', { class: 'wk-day' + (i === 0 ? ' today' : '') },
        h('h4', {}, h('span', {}, i === 0 ? 'TODAY' : dt.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase()), h('span', {}, String(dt.getDate()))),
        ...list.map((s) => h('button', { type: 'button', class: 'wk-sh' + (quoted(s) ? ' q' : ' c') + (s.anyClash ? ' x' : ''),
          title: [s.title, s.start_time, quoted(s) ? INQUIRY : 'Confirmed', s.anyClash ? 'Clash' : null].filter(Boolean).join(' · '),
          onclick: (() => open(s.shoot_id)) as EventListener }, (s.anyClash ? '! ' : '') + (shortTime(s.start_time) ? shortTime(s.start_time) + ' ' : '') + s.title)),
        list.length ? null : h('span', { class: 'wk-none' }, '—'),
        loadBar);
    })),
    h('p', { class: 'lane-key' }, h('span', {}, h('i', { class: 'k-c' }), 'Confirmed'), h('span', {}, h('i', { class: 'k-q' }), INQUIRY),
      h('span', {}, h('i', { class: 'k-x' }), 'Same person, overlapping'))));

  // Crew load: booked vs quoted shoot hours, next 14 days (crew_workload).
  const load = [...people].sort((a, b) => (b.booked + b.quoted) - (a.booked + a.quoted) || a.name.localeCompare(b.name));
  const most2 = Math.max(1, ...load.map((p) => Math.max(+p.booked, +p.quoted)));
  root.append(h('section', { class: 'hx-p lane-panel', id: 'sec-load' },
    h('h3', { class: 'hx-l' }, 'Crew load · hours, next 14 days'),
    load.length ? h('div', { class: 'ld', role: 'list' }, ...load.map((p) => {
      const c = safe(p.color);
      const b = +p.booked, q = +p.quoted;
      const svg = svgEl('svg', { class: 'ld-bars', viewBox: '0 0 100 20', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
      const bk = svgEl('rect', { x: 0, y: 1, width: b ? Math.max(1, 100 * b / most2) : 0, height: 8, fill: c });
      bk.append(Object.assign(svgEl('title', {}), { textContent: `${p.name} · booked ${b}h` }));
      const qt = svgEl('rect', { x: 0, y: 11, width: q ? Math.max(1, 100 * q / most2) : 0, height: 8, fill: c, 'fill-opacity': .18,
        stroke: c, 'stroke-dasharray': '3 2', 'vector-effect': 'non-scaling-stroke' });
      qt.append(Object.assign(svgEl('title', {}), { textContent: `${p.name} · quoted ${q}h` }));
      svg.append(bk, qt);
      return h('div', { class: 'ld-row', role: 'listitem', title: `${p.name} · ${b}h booked · ${q}h quoted`,
        'aria-label': `${p.name}: ${b} hours booked, ${q} quoted` },
      h('span', { class: 'ld-name' }, bar(c, true), ' ', p.name), svg,
      h('span', { class: 'ld-v' }, h('b', {}, b + 'h'), h('span', {}, q + 'h')));
    })) : h('p', { class: 'empty' }, 'No one to show.'),
    h('p', { class: 'lane-key' }, h('span', {}, h('i', { class: 'k-c' }), 'Booked'), h('span', {}, h('i', { class: 'k-q' }), INQUIRY))));
}
