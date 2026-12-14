// Who's free (F27, 0044): Zuhayr and Huzaifa. One week of the team's Availability as a grid
// (people × days: free hours, busy, edits only, the shoots they hold), then the open jobs that
// week with Assign / Offer (the picker, best fit first). Partner doesn't get Zuhayr's row.
import { h } from '../lib/dom';
import { runs, teamWeek, type WeekCell } from '../lib/crewflow';
import { listTickets, isOpenNow, type Ticket } from '../lib/data';
import { mondayOf } from '../lib/pay';
import { dayLong, plusDays, todayCentral, weekday } from '../lib/when';
import { openPicker } from './picker';
import { assignControl } from './assignmenu';
import { partLabel, when } from './tickets';
import { emptyState } from './ui';
import type { Ctx } from '../modules/types';
import '../styles/crewflow.css';

let from: string | null = null; // the Monday on screen, kept while the app is open
// Remote control "Fill open jobs" (0052): only the shoots nobody holds, from today, two weeks.
let unfilled = false;
export function askUnfilled(): void { unfilled = true; from = null; }

export async function whosFreeScreen(ctx: Ctx): Promise<HTMLElement> {
  const t0 = todayCentral();
  const thisMon = mondayOf(t0);
  from ??= thisMon;
  const to = plusDays(from, 6);
  const [cells, tickets] = await Promise.all([teamWeek(from), listTickets()]);
  const go = (d: string) => { from = d; ctx.refresh(); };

  const nav = h('div', { class: 'wf-nav' },
    h('button', { type: 'button', class: 'btn small', onclick: (() => go(plusDays(from!, -7))) as EventListener }, 'Previous'),
    h('b', {}, from === thisMon ? 'This week' : from === plusDays(thisMon, 7) ? 'Next week' : `Week of ${dayLong(from)}`),
    h('span', { class: 'sp' }),
    from !== thisMon ? h('button', { type: 'button', class: 'btn small', onclick: (() => go(thisMon)) as EventListener }, 'This week') : null,
    h('button', { type: 'button', class: 'btn small', onclick: (() => go(plusDays(from!, 7))) as EventListener }, 'Next'));

  const days = Array.from({ length: 7 }, (_, i) => plusDays(from!, i));
  let grid: HTMLElement;
  if (!cells) grid = h('p', { class: 'empty' }, "The team's availability didn't load. Pull down to try again.");
  else if (!cells.length) grid = emptyState('Nobody on the team yet.', ['People', () => ctx.go('people')]);
  else {
    const people = [...new Map(cells.map((c) => [c.person_id, c])).values()];
    const cell = (c: WeekCell | undefined) => {
      if (!c) return h('td', { class: 'c' }, '—');
      const bk = c.booked.map((b) => h('span', { class: 'bk' }, [b.start_time, b.title].filter(Boolean).join(' ')));
      if (c.mode === 'edit' && c.free.length) return h('td', { class: 'c busy' }, 'Edits only', ...bk);
      if (c.free.length) return h('td', { class: 'c free' }, runs(c.free), ...bk);
      if (c.busy.length) return h('td', { class: 'c busy' }, 'Busy', ...bk);
      return h('td', { class: 'c' }, 'Not set', ...bk);
    };
    const empty = people.filter((p) => !cells.some((c) => c.person_id === p.person_id && (c.free.length || c.busy.length)));
    const scroller = h('div', { class: 'wf-scroll' }, h('table', { class: 'wf' },
      h('tr', {}, h('th', { scope: 'col' }, 'Who'), ...days.map((d) => h('th', { scope: 'col', class: d === t0 ? 'today' : '' }, `${weekday(d)} ${Number(d.slice(8))}`))),
      ...people.map((p) => h('tr', {},
        h('td', { class: 'wf-name' }, p.name.split(' ')[0]),
        ...days.map((d) => cell(cells.find((c) => c.person_id === p.person_id && c.day === d)))))));
    // On a phone the grid scrolls sideways: start at today, not at Monday.
    requestAnimationFrame(() => {
      const th = scroller.querySelector<HTMLElement>('th.today');
      const name = scroller.querySelector<HTMLElement>('td.wf-name');
      if (th && name) scroller.scrollLeft = Math.max(0, th.offsetLeft - name.offsetWidth - 8);
    });
    grid = h('div', {},
      scroller,
      h('p', { class: 'wf-key' }, h('span', {}, 'Green: free hours. Shoots they hold show under the hours. Times are Central.')),
      empty.length ? h('p', { class: 'meta muted' }, `Nothing set this week: ${empty.map((p) => p.name.split(' ')[0]).join(', ')}. They get a reminder Sunday at 6 PM.`) : null);
  }

  // Open jobs this week, soonest first. Unfilled: open shoot parts from today, next 14 days.
  const inWeek = (t: Ticket) => { const d = t.day ?? t.due; return !!d && d >= from! && d <= to; };
  const soon = (t: Ticket) => t.part === 'shoot' && !!t.day && t.day >= t0 && t.day <= plusDays(t0, 13);
  const open = tickets.filter((t) => isOpenNow(t) && !t.is_test && (unfilled ? soon(t) : inWeek(t)))
    .sort((a, b) => (a.day ?? a.due ?? '').localeCompare(b.day ?? b.due ?? ''));
  const owner = ctx.me.role === 'owner';
  const showAll = unfilled ? h('button', { type: 'button', class: 'btn small', onclick: (() => { unfilled = false; ctx.refresh(); }) as EventListener }, 'Show all open jobs') : null;
  const jobs = open.length
    ? h('div', { class: 'list' }, ...open.map((t) => h('div', { class: 'job' },
      h('b', {}, t.title),
      h('div', { class: 'meta muted' }, [partLabel(t), when(t), t.place].filter(Boolean).join(' · ')),
      // Zuhayr: Assign ▾ (0052). Huzaifa: Offer through the picker, as before.
      owner ? assignControl(ctx, { ticket: t.id, title: t.title, holder: null })
        : h('div', { class: 'actions mt8 ack' }, h('button', { type: 'button', class: 'btn small',
          onclick: (() => void openPicker(ctx, { ticket_id: t.id, title: t.title, when: [partLabel(t), when(t), t.place].filter(Boolean).join(' · ') })) as EventListener },
        'Offer')))))
    : h('p', { class: 'empty' }, unfilled ? 'Every shoot in the next two weeks has crew.' : 'No open jobs this week.');

  return h('div', { class: 'wf-page' }, h('h2', {}, "Who's free"), nav, grid,
    h('div', { class: 'row-line' }, h('h3', { class: 'jobs-h' }, unfilled ? `Unfilled shoots, next 2 weeks (${open.length})` : `Open jobs this week (${open.length})`), showAll), jobs);
}
