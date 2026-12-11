// Schedule: the master calendar (this or next month, everyone color-coded, name chips to show
// one person, names on shoots, double-booked marks), the next 7 days with clashes, the shoots
// list (Upcoming / Needs crew / Confirmed / Quoted / Past), revenue on the calendar by week and
// crew load for 14 days.
//
// Phone: the calendar opens as an agenda (one row per shoot, names as chips) with a Month
// toggle; the month grid shows first names only. Laptop: the month grid, with times and shoots.
import { h } from '../../lib/dom';
import type { CcCalRow, CcWeekShoot } from '../../lib/command-types';
import { openShoot } from '../../lib/shootlink';
import { shootStatus } from '../../lib/status';
import { day, dayLong, dayShort, monthYear, plusDays, weekday } from '../../lib/when';
import { bars, card, chips, k$, list, none, part, section, skel, tint, waiting, type CC, type Env } from './parts';

/** One person on one shoot, as the calendar draws it (from command_center().cal). */
export interface CCal {
  day: string; time: string; shoot_id: string; shoot: string; stage: 'confirmed' | 'quoted'; place: string; type: string;
  hours: number; person: string; color: string | null; clash: boolean; start: string;
}
/** cal rows → calendar rows. Nobody on it = "Unassigned". */
export function calRows(rows: CcCalRow[]): CCal[] {
  return rows.map((r) => ({
    day: r.day, time: r.start_time ?? '', start: r.start_time ?? '', shoot_id: r.shoot_id, shoot: r.title, stage: r.status === 'tentative' ? 'quoted' : 'confirmed',
    place: r.place ?? '', type: r.kind ?? '', hours: r.est_hours ?? 0, person: r.name ?? 'Unassigned', color: r.color, clash: r.clash,
  }));
}

// What he picked, kept across redraws. cal.person is shared with the crew lanes.
export const cal = { person: 'All', month: 0 as 0 | 1, view: null as null | 'month' | 'agenda' };
let shootsF = 'up';

const noon = (ymd: string) => new Date(ymd + 'T12:00:00Z');
const dow = (ymd: string) => noon(ymd).getUTCDay();
const first = (name: string) => name.split(' ')[0];
const status = (stage: CCal['stage'], crewed: boolean) => shootStatus(stage === 'quoted' ? 'tentative' : 'scheduled', crewed);

/** First day of this month (0) or next (1). */
function monthStart(today: string, n: 0 | 1): string {
  const [y, m] = today.split('-').map(Number);
  const mm = m + n;
  return `${mm > 12 ? y + 1 : y}-${String(((mm - 1) % 12) + 1).padStart(2, '0')}-01`;
}

/** One shoot from the calendar rows (rows are per person), with everyone on it. */
interface Shoot { key: string; rows: CCal[]; day: string; time: string; shoot: string; shoot_id: string | null; stage: CCal['stage']; place: string; type: string; hours: number; people: CCal[]; clash: boolean }
function shoots(rows: CCal[]): Shoot[] {
  const m = new Map<string, Shoot>();
  for (const r of rows) {
    const k = (r.shoot_id ?? r.shoot) + '|' + r.day;
    const s = m.get(k) ?? { key: k, rows: [], day: r.day, time: r.time, shoot: r.shoot, shoot_id: r.shoot_id, stage: r.stage, place: r.place, type: r.type, hours: r.hours, people: [], clash: false };
    s.rows.push(r);
    if (r.person !== 'Unassigned') s.people.push(r);
    s.clash ||= r.clash;
    m.set(k, s);
  }
  return [...m.values()].sort((a, b) => a.day.localeCompare(b.day) || minutes(a.time) - minutes(b.time));
}

/** "2 PM" → minutes since midnight, for sorting (no time sorts last). */
function minutes(t: string): number {
  const m = /(\d{1,2})(?::(\d\d))?\s*(a|p)?/i.exec(t);
  if (!m) return 24 * 60;
  let hh = +m[1] % 12; if (/p/i.test(m[3] ?? '') || (!m[3] && hh >= 1 && hh <= 6)) hh += 12;
  return hh * 60 + (+(m[2] ?? 0));
}

const go = (env: Env, id: string | null) => (id ? () => openShoot(env.ctx, id, 'home') : undefined);

/** A name chip in the person's color, with the double-booked mark. */
const nameChip = (r: CCal, short = false) => tint(h('span', { class: 'cc-name' + (r.clash ? ' clash' : ''), title: r.clash ? `${r.person} is double-booked` : r.person },
  h('i', { class: 'cc-dot', 'aria-hidden': 'true' }), short ? first(r.person) : r.person, r.clash ? h('span', { class: 'cc-x' }, ' Double-booked') : null), r.color);

// ---------------------------------------------------------------- master calendar

function legend(): HTMLElement {
  return h('p', { class: 'cc-key' },
    h('span', {}, h('i', { class: 'ev-k' }), 'Booked'), h('span', {}, h('i', { class: 'ev-k q' }), 'Inquiry (quoted)'),
    h('span', {}, h('i', { class: 'ev-k x' }), 'Double-booked'));
}

function monthGrid(env: Env, rows: CCal[], start: string, narrow: boolean): HTMLElement {
  const gridStart = plusDays(start, -dow(start));
  const month = start.slice(0, 7);
  const cells: HTMLElement[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w) => h('div', { class: 'cc-wd', 'aria-hidden': 'true' }, narrow ? w[0] : w));
  for (let i = 0; i < 42; i++) {
    const d = plusDays(gridStart, i);
    if (i >= 35 && d.slice(0, 7) !== month) break;
    const ev = rows.filter((r) => r.day === d);
    const cls = 'cc-mc' + (d.slice(0, 7) !== month ? ' out' : '') + (d === env.today ? ' today' : '') + ([0, 6].includes(dow(d)) ? ' we' : '');
    const max = narrow ? 3 : 4;
    cells.push(h('div', { class: cls, 'aria-label': `${dayLong(d)}: ${ev.length ? ev.map((r) => `${r.person} ${r.shoot}`).join(', ') : 'nothing'}` },
      h('b', {}, String(Number(d.slice(8)))),
      ...ev.slice(0, max).map((r) => tint(h('button', {
        type: 'button', class: 'ev' + (r.stage === 'quoted' ? ' q' : '') + (r.clash ? ' x' : '') + (cal.person !== 'All' && r.person !== cal.person ? ' dim' : ''),
        title: `${r.person}: ${r.shoot}${r.time ? ' · ' + r.time : ''}${r.place ? ' · ' + r.place : ''} · ${status(r.stage, r.person !== 'Unassigned')}${r.clash ? ' · Double-booked' : ''}`,
        onclick: go(env, r.shoot_id) as EventListener | undefined,
      }, h('span', { class: 'ev-who' }, first(r.person)), narrow ? null : h('span', { class: 'ev-what' }, ` · ${r.time ? r.time + ' ' : ''}${r.shoot}`)), r.color)),
      ev.length > max ? h('span', { class: 'cc-more', title: ev.slice(max).map((r) => `${r.person}: ${r.shoot}`).join('\n') }, `+${ev.length - max} more`) : null));
  }
  return h('div', { class: 'cc-month' + (narrow ? ' narrow' : '') }, ...cells);
}

function agenda(env: Env, rows: CCal[], start: string): HTMLElement {
  const month = start.slice(0, 7);
  const list_ = shoots(rows.filter((r) => r.day.slice(0, 7) === month && (cal.month === 1 || r.day >= env.today)))
    .filter((s) => cal.person === 'All' || s.rows.some((r) => r.person === cal.person));
  if (!list_.length) return none(cal.person === 'All' ? 'No shoots this month.' : `Nothing for ${cal.person} this month.`);
  const days = [...new Set(list_.map((s) => s.day))];
  return h('div', { class: 'cc-agenda' }, ...days.flatMap((d) => [
    h('p', { class: 'cc-g' + (d === env.today ? ' now' : '') }, day(d, env.today)),
    ...list_.filter((s) => s.day === d).map((s) => h('button', { type: 'button', class: 'cc-ag' + (s.stage === 'quoted' ? ' q' : '') + (s.clash ? ' x' : ''), onclick: go(env, s.shoot_id) as EventListener | undefined },
      h('span', { class: 'cc-ag-t' }, s.time || 'All day'),
      h('span', { class: 'cc-ag-m' }, h('b', {}, s.shoot), s.place ? h('small', {}, s.place) : null,
        h('span', { class: 'cc-names' }, ...(s.people.length ? s.people.map((r) => nameChip(r)) : [h('span', { class: 'cc-name none' }, 'No crew yet')]))),
      h('span', { class: 'chip ' + (s.stage === 'quoted' ? 'wn' : 'ok') }, status(s.stage, s.people.length > 0)))),
  ]));
}

function master(d: CC, env: Env): HTMLElement {
  const rows = d.cal ? calRows(d.cal) : undefined;
  const body = !env.ready ? skel(4) : !rows ? waiting() : (() => {
    const start = monthStart(env.today, cal.month);
    const inRange = (r: CCal) => r.day.slice(0, 7) === start.slice(0, 7);
    const narrow = window.innerWidth < 700;
    const view = cal.view ?? (narrow ? 'agenda' : 'month');
    const people = [...new Map((d.crew ?? []).map((c) => [c.name, c.color] as const)).entries()];
    for (const r of rows) if (!people.some(([n]) => n === r.person)) people.push([r.person, r.color]);
    const n = (p: string) => rows.filter((r) => inRange(r) && (p === 'All' || r.person === p)).length;
    return h('div', {},
      h('div', { class: 'cc-calbar' },
        chips([{ v: '0', label: 'This month' }, { v: '1', label: 'Next month' }], String(cal.month), (v) => { cal.month = v === '1' ? 1 : 0; env.redraw(); }, 'Month'),
        chips([{ v: 'agenda', label: 'Agenda' }, { v: 'month', label: 'Month' }], view, (v) => { cal.view = v as 'agenda' | 'month'; env.redraw(); }, 'View')),
      chips([{ v: 'All', label: 'All', n: n('All') }, ...people.map(([p, c]) => ({ v: p, label: p, n: n(p), color: c ?? 'var(--text3)' }))], cal.person,
        (v) => { cal.person = v; env.redraw(); }, 'Show one person'),
      h('p', { class: 'cc-mtitle' }, monthYear(start)),
      view === 'month' ? monthGrid(env, rows, start, narrow) : agenda(env, rows, start),
      legend());
  })();
  return part('master', 'Master calendar', body);
}

// ---------------------------------------------------------------- next 7 days

function week(d: CC, env: Env): HTMLElement {
  const rows = d.week;
  const body = list(env, rows, 'No shoots in the next 7 days.', (r: CcWeekShoot[]) => h('div', {},
    h('p', { class: 'meta' }, `${r.length} shoots · ${r.filter((x) => x.status !== 'tentative').length} booked · `, h('b', { class: r.some((x) => x.clash) ? 'late' : '' }, `${r.filter((x) => x.clash).length} clashes`)),
    h('div', { class: 'cc-week' }, ...Array.from({ length: 7 }, (_, i) => {
      const dd = plusDays(env.today, i);
      const items = r.filter((x) => x.day === dd);
      return h('div', { class: 'cc-wday' + (i === 0 ? ' today' : '') },
        h('p', { class: 'cc-wh' }, h('span', {}, i === 0 ? 'Today' : weekday(dd)), h('span', {}, dayShort(dd))),
        ...items.map((x) => tint(h('button', {
          type: 'button', class: 'cc-sh' + (x.status === 'tentative' ? ' q' : '') + (x.clash ? ' x' : '') + (x.no_crew ? ' nc' : ''),
          title: [x.title, x.crew.map((c) => c.name).join(', ') || 'No crew', shootStatus(x.status, !x.no_crew), x.clash ? 'Same crew, overlapping' : ''].filter(Boolean).join(' · '),
          onclick: go(env, x.shoot_id) as EventListener | undefined,
        }, h('b', {}, `${x.start_time ? x.start_time + ' ' : ''}${x.title}`), h('small', {}, x.crew.length ? x.crew.map((c) => first(c.name)).join(', ') : 'No crew yet'), x.clash ? h('small', { class: 'late' }, 'Same crew, overlapping') : null), x.crew[0]?.color)),
        items.length ? null : h('p', { class: 'faint cc-free' }, 'Free'));
    }))));
  return part('week', 'Next 7 days', body);
}

// ---------------------------------------------------------------- shoots list

const SH_F: [string, string][] = [['up', 'Upcoming'], ['nc', 'Needs crew'], ['conf', 'Confirmed'], ['quote', 'Quoted'], ['past', 'Earlier this month']];

function weekLabel(dd: string, today: string): string {
  const mon = (x: string) => plusDays(x, -((dow(x) + 6) % 7));
  const w0 = mon(today), w = mon(dd);
  if (w < w0) return monthYear(dd);
  if (w === w0) return 'This week';
  if (w === plusDays(w0, 7)) return 'Next week';
  return w <= plusDays(w0, 28) ? `Week of ${dayShort(w)}` : monthYear(dd);
}

function shootsList(d: CC, env: Env): HTMLElement {
  const body = list(env, d.cal, 'No shoots on the calendar.', (raw: CcCalRow[]) => {
    const all = shoots(calRows(raw));
    const up = all.filter((s) => s.day >= env.today);
    const pick: Record<string, Shoot[]> = {
      up, nc: up.filter((s) => !s.people.length), conf: up.filter((s) => s.stage === 'confirmed'), quote: up.filter((s) => s.stage === 'quoted'),
      past: all.filter((s) => s.day < env.today).reverse(), // cal starts on the 1st: past = earlier this month
    };
    const show = pick[shootsF] ?? up;
    let g = '';
    const out: HTMLElement[] = [];
    for (const s of show) {
      const label = weekLabel(s.day, env.today);
      if (label !== g) { g = label; out.push(h('p', { class: 'cc-g' }, label)); }
      out.push(h('button', { type: 'button', class: 'cc-shoot' + (s.people.length ? '' : ' nc') + (s.stage === 'quoted' ? ' q' : ''), onclick: go(env, s.shoot_id) as EventListener | undefined },
        h('span', { class: 'cc-date' }, h('small', {}, weekday(s.day)), h('b', {}, String(Number(s.day.slice(8)))), h('small', {}, dayShort(s.day).split(' ')[0])),
        h('span', { class: 'cc-ag-m' }, h('b', {}, s.shoot), h('small', {}, [s.time, s.place, s.type, s.hours ? `${s.hours}h` : ''].filter(Boolean).join(' · ')),
          h('span', { class: 'cc-names' }, ...(s.people.length ? s.people.map((r) => nameChip(r)) : [h('span', { class: 'cc-name none' }, 'No crew yet')]))),
        h('span', { class: 'cc-val' }, h('span', { class: 'chip ' + (s.stage === 'quoted' ? 'wn' : 'ok') }, status(s.stage, s.people.length > 0)))));
    }
    return h('div', {},
      h('p', { class: 'meta' }, `${up.length} upcoming · `, h('b', { class: pick.nc.length ? 'late' : '' }, `${pick.nc.length} need crew`), ' · tap one to open it'),
      chips(SH_F.map(([v, label]) => ({ v, label, n: pick[v].length })), shootsF, (v) => { shootsF = v; env.redraw(); }, 'Show shoots'),
      out.length ? h('div', { class: 'cc-shoots' }, ...out) : none('No shoots here.'));
  });
  return part('shoots', 'Shoots', body);
}

// ---------------------------------------------------------------- money and load on the calendar

function ahead(d: CC, env: Env): HTMLElement {
  // Built from deal dates in the Leads mirror (0034): say so until it has synced once.
  if (env.ready && d.at && !d.at.leads) return card('Revenue on the calendar · next 8 weeks', none('Leads not connected yet'));
  const body = list(env, d.ahead, 'Nothing booked in the next 8 weeks.', (r) => h('div', {},
    h('p', { class: 'meta' }, h('b', { class: 'hx-glow' }, k$(r.reduce((a, x) => a + x.confirmed, 0))), ' confirmed · ', h('b', {}, k$(r.reduce((a, x) => a + x.quoted, 0))), ' quoted'),
    bars(r, (x) => `Week of ${dayShort(x.week)}`, [{ v: (x) => x.confirmed, cls: 'b1', name: 'booked' }, { v: (x) => x.quoted, cls: 'b2', name: 'quoted' }], k$, 'Confirmed and quoted shoot value per week, next 8 weeks')));
  return card('Revenue on the calendar · next 8 weeks', body);
}

function load(d: CC, env: Env): HTMLElement {
  const body = list(env, d.load, 'Nobody booked in the next 14 days.', (r) =>
    bars(r, (x) => x.name, [{ v: (x) => x.booked, cls: 'b1', name: 'booked' }, { v: (x) => x.quoted, cls: 'b2', name: 'quoted' }], (n) => `${Math.round(n * 10) / 10}h`, 'Crew hours in the next 14 days'));
  return card('Crew load · hours, next 14 days', body);
}

export function schedule(d: CC, env: Env): HTMLElement {
  const clashes = (d.week ?? []).filter((x) => x.clash).length;
  return section('schedule', 'Schedule', clashes ? `${clashes} clash${clashes > 1 ? 'es' : ''}` : null,
    master(d, env), week(d, env), shootsList(d, env), h('div', { class: 'cc-two' }, ahead(d, env), load(d, env)));
}
