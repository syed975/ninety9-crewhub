// Schedule: shoots on a calendar. Agenda (default on phones), Week, Month (default on laptops).
// Crew: their own shoots plus confirmed ones with an open spot they can grab. Owner/partner:
// every shoot with crew colors, Quoted ones marked, and "Who's free" for a picked day from
// Availability. Tap a shoot to open its page. Rows come from schedule_shoots() / who_is_free()
// (0020): private clients by job type for crew, no prices for anyone.
// Owner/partner also get Master / Lanes / Load (screens/schedule-lead.ts, 0029).
// Since 0032 (Slate) this is the one Schedule tab: the shoot list (shoots.ts) is its first
// view ("Mine" for crew, the default; their calendar is "All open": shoots with a spot to
// grab). The shoot page opens here too (?shoot=<id>), and ?tab=shoots links land on the list.
// 0065: grey tickets (booking proposals not confirmed yet) on their dates and a Needs crew row
// under shoots with an open spot, for Zuhayr (schedgrey.ts; the partner sees grey tickets only
// with partner_money, crew never). One extra call per range (schedule_extras).
// 0067: grey tickets carry a type (shoot / edit / retainer / meeting); Zuhayr also sees his meetings
// and light "planned" placeholders for retainer cycles in the next 4 weeks, and a Drop button.
// 0068: reminder links open the list at the grey tickets or one shoot's Needs crew row.
import { dot, h } from '../lib/dom';
import { addDays, centralToday, hourRuns, isoDay, longDay, scheduleShoots, whoIsFree, type SchedShoot } from '../lib/shoots';
import { openShoot, shootParam } from '../lib/shootlink';
import { assignControl } from './assignmenu';
import { takeSeg } from '../lib/nav';
import { shootStatus } from '../lib/status';
import { shootsScreen } from './shoots';
import { shootPageScreen } from './shoot';
import type { Ctx } from '../modules/types';
import { leadView, type LeadView } from './schedule-lead';
import '../styles/shoots.css';
import { monthYear } from '../lib/when';
import { emptyState, segScroller } from './ui';
import { scheduleExtras, takeGreyOnly, type Extras, type Grey, type Meeting, type Planned } from '../lib/schedgrey';
import { greyCard, meetingCard, needsCrewRow, plannedCard } from './schedgrey';
import { dropButton } from './drop';

type View = 'list' | 'agenda' | 'week' | 'month' | LeadView;
const VIEW_KEY = 'crewhub-schedule-view';
const CREW_VIEWS: [View, string][] = [['list', 'Mine'], ['agenda', 'All open'], ['week', 'Week'], ['month', 'Month']];
const LEAD_VIEWS: [View, string][] = [['list', 'List'], ['agenda', 'Agenda'], ['week', 'Week'], ['month', 'Month'], ['master', 'Master'], ['lanes', 'Lanes'], ['load', 'Load']];

// Kept between redraws (live updates, after an action) while the app is open.
let anchor = '';      // a day inside the week/month on screen
let picked = '';      // the day picked in Month/Week (shows its shoots + who's free)

// Crew open on "Mine" every time; owner/partner keep the view they last picked.
function savedView(views: [View, string][], lead: boolean): View {
  const v = lead ? localStorage.getItem(VIEW_KEY) as View | null : crewView;
  if (v && views.some(([k]) => k === v)) return v;
  return lead && window.matchMedia('(min-width: 900px)').matches ? 'month' : 'list';
}
let crewView: View | null = null; // crew: this visit only

const monday = (d: string) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return isoDay(x); };
const monthStart = (d: string) => d.slice(0, 8) + '01';

export async function scheduleScreen(ctx: Ctx): Promise<HTMLElement> {
  const lead = ctx.me.role !== 'crew';
  const seg = takeSeg('schedule'); // ?tab=shoots asks for the list
  const shoot = shootParam();
  if (shoot) return shootPageScreen(ctx, shoot);
  const today = centralToday();
  if (!anchor) anchor = today;
  if (!picked) picked = today;
  const views = lead ? LEAD_VIEWS : CREW_VIEWS;
  // F57 reminder links: section=grey (grey ticket nudge) and section=nc-<shoot> (no crew alarm) open the
  // list, where both blocks live; the shell then scrolls to #sec-grey / #sec-nc-<shoot>.
  if (seg === 'list' || (lead && (seg === 'grey' || seg?.startsWith('nc-')))) setView('list', lead);
  const view = savedView(views, lead);
  const reload = () => ctx.refresh();
  // The title, with Drop for Zuhayr (0067).
  // F62: Tickets (manage, edit, remove, make tickets) one tap from here for Zuhayr and Huzaifa.
  const title = () => h('div', { class: 'sched-h' }, h('h2', {}, 'Schedule'),
    lead ? h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.go('tickets')) as EventListener }, 'Tickets') : null,
    ctx.me.role === 'owner' ? dropButton(reload) : null);

  // Remote → "N new on Schedule": grey tickets only, next 60 days.
  if (lead && takeGreyOnly()) {
    const x = await scheduleExtras(today, addDays(today, 60));
    const list = x?.grey ?? [];
    return h('div', { class: 'sched' }, title(), viewTabs(views, view, lead, reload),
      h('div', { class: 'gt-only' }, h('b', {}, 'Not confirmed yet'),
        h('button', { type: 'button', class: 'linkbtn', onclick: reload as EventListener }, 'Show everything')),
      list.length ? h('div', { class: 'gt-list' }, ...list.map((g) => greyCard(ctx, g, reload, today))) : h('p', { class: 'empty' }, 'Nothing waiting.'));
  }

  // The shoot list (shoots.ts): crew see their own shoots, owner/partner every upcoming one.
  // Zuhayr: grey tickets and Needs crew for the next 30 days above it.
  if (view === 'list') {
    const [list, x] = await Promise.all([shootsScreen(ctx), lead ? scheduleExtras(today, addDays(today, 30)) : Promise.resolve(null)]);
    return h('div', { class: 'sched' }, title(), viewTabs(views, view, lead, reload), extrasBlock(ctx, x, today, reload), list);
  }

  // Master / Lanes / Load: their own reads and drawing.
  if (view === 'master' || view === 'lanes' || view === 'load') {
    const root = h('div', { class: 'sched' }, title(), viewTabs(views, view, lead, () => ctx.refresh()));
    await leadView(ctx, view, root);
    return root;
  }

  // Date range for the view.
  let from: string, to: string, heading: string;
  if (view === 'agenda') {
    from = today; to = addDays(today, 30); heading = 'Next 30 days';
  } else if (view === 'week') {
    from = monday(anchor); to = addDays(from, 6);
    heading = `${longDay(from)} – ${longDay(to)}`;
  } else {
    const first = monthStart(anchor);
    from = monday(first); to = addDays(from, 41);
    heading = monthYear(first);
  }

  const [rows, free, extras] = await Promise.all([
    scheduleShoots(from, to),
    lead && view !== 'agenda' ? whoIsFree(picked) : Promise.resolve([]),
    lead ? scheduleExtras(from > today ? from : today, to) : Promise.resolve(null),
  ]);
  const greyBy = new Map<string, Grey[]>();
  for (const g of extras?.grey ?? []) if (g.day) greyBy.set(g.day, [...(greyBy.get(g.day) ?? []), g]);
  const crewBy = new Map((extras?.crew ?? []).map((c) => [c.shoot_id, c]));
  const meetBy = new Map<string, Meeting[]>();
  for (const m of extras?.meetings ?? []) meetBy.set(m.day, [...(meetBy.get(m.day) ?? []), m]);
  const planBy = new Map<string, Planned[]>();
  for (const p of extras?.planned ?? []) planBy.set(p.day, [...(planBy.get(p.day) ?? []), p]);
  /** Meetings and planned retainer cycles for a day (Zuhayr). */
  const dayExtras = (d: string) => [
    (meetBy.get(d) ?? []).length ? h('div', { class: 'gt-list' }, ...meetBy.get(d)!.map((m) => meetingCard(m, reload))) : null,
    (planBy.get(d) ?? []).length ? h('div', { class: 'gt-list' }, ...planBy.get(d)!.map(plannedCard)) : null,
  ];
  /** A shoot row, then its Needs crew row (Zuhayr). */
  const withCrew = (r: SchedShoot, el: HTMLElement) => crewBy.has(r.shoot_id) && ctx.me.role === 'owner'
    ? h('div', { class: 'nc-wrap' }, el, needsCrewRow(ctx, crewBy.get(r.shoot_id)!, reload, false)) : el;
  const redraw = () => ctx.refresh();
  const root = h('div', { class: 'sched' }, title());

  // View switch + prev/next.
  root.append(viewTabs(views, view, lead, redraw));
  if (view !== 'agenda') {
    const step = (n: number) => () => {
      anchor = view === 'week' ? addDays(anchor, 7 * n) : (() => { const x = new Date(monthStart(anchor) + 'T12:00:00'); x.setMonth(x.getMonth() + n); return isoDay(x); })();
      redraw();
    };
    root.append(h('div', { class: 'sched-nav' },
      h('button', { type: 'button', class: 'btn small', 'aria-label': 'Earlier', onclick: step(-1) as EventListener }, 'Prev'),
      h('b', {}, heading),
      h('button', { type: 'button', class: 'btn small', 'aria-label': 'Later', onclick: step(1) as EventListener }, 'Next'),
      h('button', { type: 'button', class: 'btn small', onclick: (() => { anchor = today; picked = today; redraw(); }) as EventListener }, 'Today')));
  }

  if (rows === null) {
    root.append(h('p', { class: 'empty' }, "The schedule didn't load. Pull down to try again."));
    return root;
  }
  const byDay = new Map<string, SchedShoot[]>();
  for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const open = (r: SchedShoot) => openShoot(ctx, r.shoot_id, 'schedule');

  if (view === 'agenda') {
    // Crew "All open": shoots with a spot to grab (their own are under Mine).
    if (!lead) {
      for (const [d, list] of byDay) { const o = list.filter((r) => !r.mine); if (o.length) byDay.set(d, o); else byDay.delete(d); }
    }
    const days = [...new Set([...byDay.keys(), ...greyBy.keys(), ...meetBy.keys(), ...planBy.keys()])].sort();
    const undated = (extras?.grey ?? []).filter((g) => !g.day);
    if (undated.length) root.append(h('section', { class: 'agenda-day' }, h('h3', {}, 'No date yet'), h('div', { class: 'gt-list' }, ...undated.map((g) => greyCard(ctx, g, reload, today)))));
    root.append(days.length
      ? h('div', { class: 'agenda' }, ...days.map((day) => h('section', { class: 'agenda-day' },
        h('h3', {}, day === today ? 'Today · ' + longDay(day) : longDay(day)),
        h('div', { class: 'list' }, ...(byDay.get(day) ?? []).map((r) => withCrew(r, withAssign(ctx, r, shootItem(r, lead, open))))),
        (greyBy.get(day) ?? []).length ? h('div', { class: 'gt-list' }, ...greyBy.get(day)!.map((g) => greyCard(ctx, g, reload, today))) : null,
        ...dayExtras(day))))
      : lead ? emptyState('No shoots in the next 30 days.', ['Booking intake', () => ctx.go('booking')])
        : emptyState('No open shoots in the next 30 days.', ['See open jobs', () => ctx.go('jobs')]));
    return root;
  }

  // Week and month: a grid of days. Tap a day to see its shoots (and who's free) below.
  const cellCount = (d: string) => (byDay.get(d)?.length ?? 0) + (greyBy.get(d)?.length ?? 0) + (meetBy.get(d)?.length ?? 0) + (planBy.get(d)?.length ?? 0);
  const days = Array.from({ length: view === 'week' ? 7 : 42 }, (_, i) => addDays(from, i));
  const thisMonth = monthStart(anchor).slice(0, 7);
  const grid = h('div', { class: view === 'week' ? 'cal week' : 'cal month', role: 'grid', 'aria-label': heading },
    ...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => h('div', { class: 'cal-head', 'aria-hidden': 'true' }, d)),
    ...days.map((d) => {
      const list = byDay.get(d) ?? [];
      const cls = ['cal-day', d === today ? 'today' : '', d === picked ? 'picked' : '', view === 'month' && d.slice(0, 7) !== thisMonth ? 'other' : ''].filter(Boolean).join(' ');
      return h('button', { type: 'button', class: cls, 'aria-pressed': String(d === picked),
        'aria-label': `${longDay(d)}, ${list.length} ${list.length === 1 ? 'shoot' : 'shoots'}`,
        onclick: (() => { picked = d; redraw(); }) as EventListener },
      h('span', { class: 'cal-n' }, String(Number(d.slice(8)))),
      h('span', { class: 'cal-items' }, ...list.slice(0, 3).map((r) => h('span', { class: 'cal-item' + (r.status === 'tentative' ? ' quoted' : '') + (!r.crew.length ? ' needs' : '') },
        r.crew.length ? dot(r.crew[0].color) : null, h('span', { class: 'cal-t' }, r.title))),
        // Grey tickets: dashed, in the assignee's color once someone has it.
        ...(greyBy.get(d) ?? []).slice(0, Math.max(0, 3 - list.length)).map((g) => h('span', { class: 'cal-item gt-cal' },
          g.person ? dot(g.person.color) : null, h('span', { class: 'cal-t' }, g.client))),
        // Meetings (solid outline) and planned retainer cycles (faint), after shoots and grey tickets.
        ...[...(meetBy.get(d) ?? []).map((m) => h('span', { class: 'cal-item mt-cal' }, h('span', { class: 'cal-t' }, m.with ?? m.title))),
          ...(planBy.get(d) ?? []).map((p) => h('span', { class: 'cal-item pl-cal' }, h('span', { class: 'cal-t' }, p.client ?? p.title)))]
          .slice(0, Math.max(0, 3 - list.length - (greyBy.get(d)?.length ?? 0))),
        cellCount(d) > 3 ? h('span', { class: 'cal-more' }, `+${cellCount(d) - 3}`) : null));
    }));
  root.append(grid);

  const dayList = byDay.get(picked) ?? [];
  const dayGrey = greyBy.get(picked) ?? [];
  root.append(h('section', { class: 'section mt10', id: 'sec-day' }, h('h3', {}, longDay(picked)),
    dayList.length ? h('div', { class: 'list' }, ...dayList.map((r) => withCrew(r, withAssign(ctx, r, shootItem(r, lead, open))))) : null,
    dayGrey.length ? h('div', { class: 'gt-list' }, ...dayGrey.map((g) => greyCard(ctx, g, reload, today))) : null,
    ...dayExtras(picked),
    !dayList.length && !dayGrey.length && !meetBy.has(picked) && !planBy.has(picked) ? h('p', { class: 'empty' }, 'No shoots this day. Tap another day.') : null));

  if (lead) {
    root.append(h('section', { class: 'section', id: 'sec-free' }, h('h3', {}, "Who's free · " + longDay(picked)),
      free.length ? h('div', { class: 'list' }, ...free.map((f) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, dot(f.color), ' ', f.name),
          h('div', { class: 'meta' }, [
            f.free.length ? 'Free ' + hourRuns(f.free) : null,
            f.busy.length ? 'Busy ' + hourRuns(f.busy) : null,
            f.booked.length ? 'On ' + f.booked.join(', ') : null,
          ].filter(Boolean).join(' · ') || 'Not set')),
        h('span', { class: f.booked.length ? 'chip' : f.free.length ? 'chip on' : 'chip' }, f.booked.length ? 'Booked' : f.free.length ? 'Free' : 'Unknown'))))
        : h('p', { class: 'empty' }, 'No one to show.')));
  }
  return root;
}

/** List view, Zuhayr: grey tickets and Needs crew rows (next 30 days) above the shoot list. */
function extrasBlock(ctx: Ctx, x: Extras | null, today: string, reload: () => void): HTMLElement | null {
  const meets = x?.meetings ?? [];
  const planned = x?.planned ?? [];
  if (!x || (!x.grey.length && !x.crew.length && !x.asks.length && !meets.length && !planned.length)) return null;
  return h('section', { class: 'section gt-block', id: 'sec-grey' },
    x.grey.length ? h('h3', {}, `Not confirmed (${x.grey.length})`) : null,
    x.grey.length ? h('div', { class: 'gt-list' }, ...x.grey.map((g) => greyCard(ctx, g, reload, today))) : null,
    meets.length ? h('h3', {}, `Meetings (${meets.length})`) : null,
    meets.length ? h('div', { class: 'gt-list' }, ...meets.map((m) => h('div', { class: 'mt-wrap' }, h('span', { class: 'meta' }, longDay(m.day)), meetingCard(m, reload)))) : null,
    planned.length ? h('h3', {}, 'Retainers · next 4 weeks') : null,
    planned.length ? h('div', { class: 'gt-list' }, ...planned.map((p) => h('div', { class: 'mt-wrap' }, h('span', { class: 'meta' }, longDay(p.day)), plannedCard(p)))) : null,
    x.crew.length && ctx.me.role === 'owner' ? h('h3', {}, `Needs crew (${x.crew.length})`) : null,
    ...(ctx.me.role === 'owner' ? x.crew.map((c) => h('div', { class: 'nc-wrap', id: 'sec-nc-' + c.shoot_id }, h('div', { class: 'nc-shoot' }, h('b', {}, c.title), h('span', { class: 'meta' }, ` ${longDay(c.day)}${c.time ? ' · ' + c.time : ''}`)),
      needsCrewRow(ctx, c, reload))) : []),
    x.asks.length && ctx.me.role === 'owner' ? h('div', { class: 'nc-asks' }, h('h3', {}, 'Crew questions'),
      ...x.asks.map((a) => h('p', { class: 'meta' }, `${a.agent}: ${a.title}`))) : null);
}

function setView(v: View, lead: boolean): void {
  if (lead) localStorage.setItem(VIEW_KEY, v); else crewView = v;
}

function viewTabs(views: [View, string][], view: View, lead: boolean, redraw: () => void): HTMLElement {
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'View' }, ...views.map(([k, label]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === view), onclick: (() => {
      setView(k, lead); redraw();
    }) as EventListener }, label)));
  // Seven tabs don't fit a phone: fade edge + the open one kept in view (ui.ts).
  return segScroller(tabs);
}

// Zuhayr: the shoot line plus Assign ▾ beside it (0052). A row is a button, so the control
// sits next to it, not inside. Everyone else: the line alone.
function withAssign(ctx: Ctx, r: SchedShoot, row: HTMLElement): HTMLElement {
  const am = ctx.me.role === 'owner' ? assignControl(ctx, { shoot: r.shoot_id, title: r.title, holder: r.crew.length ? r.crew.map((c) => c.name.split(' ')[0]).join(', ') : null }) : null;
  return am ? h('div', { class: 'am-row' }, row, am) : row;
}

// One shoot line: time, title, place, crew dots (owner/partner) or "Yours" / "Open" (crew).
function shootItem(r: SchedShoot, lead: boolean, open: (r: SchedShoot) => void): HTMLElement {
  const tag = r.status === 'tentative' ? shootStatus(r.status)
    : lead ? (r.crew.length ? r.crew.map((c) => c.name.split(' ')[0]).join(', ') : 'Needs crew') + (r.open_slots && r.crew.length ? ` · ${r.open_slots} open` : '')
    : r.mine ? 'Yours' : 'Open';
  return h('button', { type: 'button', class: 'row tap', onclick: (() => open(r)) as EventListener },
    h('span', { class: 'when' }, r.call_time ? 'Call ' + r.call_time : r.start_time || 'All day'),
    h('span', { class: 'grow' }, h('b', {}, r.title),
      h('span', { class: 'meta block' }, [r.kind, r.place].filter(Boolean).join(' · ') || ' '),
      lead && r.crew.length ? h('span', { class: 'dots' }, ...r.crew.map((c) => dot(c.color))) : null),
    h('span', { class: 'chip' + (tag === 'Needs crew' || tag === 'Open' ? ' on' : '') }, tag));
}
