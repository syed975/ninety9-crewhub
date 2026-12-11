// Hours: clock in/out, this week's timesheet (Mon–Sun) with status and estimated pay, log
// hours by hand, this month's totals and your pay statements.
// Every pay number here is your own: my_week(), my_pay_summary() and my_pay_statements()
// only ever return the caller's rows (0005, 0022).
// showPay = false (partner without settings.partner_money): hours only, no dollars and no
// statements, same as every other partner screen.
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { field } from './ui';
import type { Person } from '../lib/auth';
import { deleteHours, listTickets, logHours, myPay } from '../lib/data';
import { addDays, centralToday, mondayOf, myClock, myStatements, myWeek, range, type HourStatus, type Statement, type WeekRow } from '../lib/pay';
import { clockCard } from './clock';
import { money, shortDate } from './fmt';
import '../styles/pay.css';
import { weekday } from '../lib/when';

const STATUS: Record<HourStatus, string> = { pending: 'Pending', approved: 'Approved', paid: 'Paid', footage: 'Needs footage' };
const hrs = (n: number) => `${Math.round(n * 100) / 100}h`;

// The week on screen. Kept while the app is open so "Previous week" survives a redraw.
let week: string | null = null;

export async function hoursScreen(me: Person, refresh: (msg?: string) => void, showPay = true): Promise<HTMLElement> {
  const t0 = centralToday();
  week ??= mondayOf(t0);
  const [rows, pay, tickets, clock, statements] = await Promise.all([
    myWeek(week), showPay ? myPay(t0.slice(0, 8) + '01') : Promise.resolve(null), listTickets(), myClock(me.id),
    showPay ? myStatements() : Promise.resolve([] as Statement[]),
  ]);
  const mine = tickets.filter((t) => t.person_id === me.id);
  const go = (w: string) => { week = w; refresh(); };

  const stats = pay ? h('div', { class: 'stats' },
    h('div', { class: 'stat' }, h('b', {}, hrs(Number(pay.hours_total))), h('span', {}, 'this month')),
    h('div', { class: 'stat' }, h('b', {}, pay.rate == null ? '—' : money(Number(pay.est_pay))), h('span', {}, pay.rate == null ? 'rate not set yet' : 'estimated pay')),
    h('div', { class: 'stat' }, h('b', {}, money(Number(pay.paid))), h('span', {}, 'paid')),
  ) : null;

  return h('div', {},
    h('h2', {}, 'Hours'),
    clockCard(me.id, clock, mine, t0, refresh),
    timesheet(week, rows, t0, go, refresh, showPay),
    logForm(me, mine, t0, refresh),
    showPay ? h('section', { class: 'section', id: 'sec-month' }, h('h3', {}, 'This month'), stats ?? h('p', { class: 'empty' }, "Couldn't load this month's totals.")) : null,
    showPay ? statementsView(statements) : null,
    showPay ? h('p', { class: 'meta muted' }, "Pay is an estimate from the hours you log. Zuhayr's records are final. Only you and Zuhayr see your pay.") : null,
  );
}

// Mon–Sun rows with each day's entries, then the week's totals.
function timesheet(start: string, rows: WeekRow[] | null, t0: string, go: (w: string) => void, refresh: (msg?: string) => void, showPay: boolean): HTMLElement {
  const nav = h('div', { class: 'week-nav' },
    h('button', { type: 'button', class: 'btn small', 'aria-label': 'Previous week', onclick: (() => go(addDays(start, -7))) as EventListener }, 'Prev'),
    h('b', {}, range(start, addDays(start, 6))),
    h('button', { type: 'button', class: 'btn small', 'aria-label': 'Next week', disabled: start >= mondayOf(t0),
      onclick: (() => go(addDays(start, 7))) as EventListener }, 'Next'));
  const sec = h('section', { class: 'section', id: 'sec-week' }, h('h3', {}, 'Timesheet'), nav);
  if (!rows) return (sec.append(h('p', { class: 'empty' }, "Couldn't load this week. Pull down to try again.")), sec);

  const days = h('div', { class: 'sheet-days' });
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    const list = rows.filter((r) => r.date === d);
    const total = list.reduce((s, r) => s + r.hours, 0);
    days.append(h('div', { class: 'sheet-day' + (d === t0 ? ' today' : '') + (list.length ? '' : ' none') },
      h('div', { class: 'sheet-date' }, h('span', {}, weekday(d)),
        h('span', { class: 'meta muted' }, shortDate(d))),
      h('div', { class: 'grow' }, ...(list.length ? list.map((r) => h('div', { class: 'sheet-entry' },
        h('div', { class: 'sheet-top' }, h('b', {}, hrs(r.hours)), h('span', { class: 'chip st-' + r.status }, STATUS[r.status]),
        r.status === 'pending' ? h('button', { type: 'button', class: 'btn small', 'aria-label': `Remove ${hrs(r.hours)} on ${shortDate(d)}`,
          onclick: (async () => { if (await ask(`Remove ${hrs(r.hours)} on ${shortDate(d)}?`, 'Remove', 'Only hours still waiting for approval can be removed.')) refresh((await deleteHours(r.id)) ?? 'Removed.'); }) as EventListener }, 'Remove') : null),
        r.note ? h('div', { class: 'meta muted' }, r.note) : null))
        : [h('span', { class: 'meta muted' }, '—')])),
      h('b', { class: 'sheet-total' }, total ? hrs(total) : '')));
  }
  const sum = (f: (r: WeekRow) => boolean) => rows.filter(f).reduce((s, r) => s + r.hours, 0);
  const est = rows.reduce((s, r) => s + r.est_pay, 0);
  sec.append(days, h('div', { class: 'stats mt10' },
    h('div', { class: 'stat' }, h('b', {}, hrs(sum(() => true))), h('span', {}, 'this week')),
    showPay ? h('div', { class: 'stat' }, h('b', {}, money(est)), h('span', {}, 'estimated pay')) : null,
    h('div', { class: 'stat' }, h('b', {}, hrs(sum((r) => r.status === 'pending' || r.status === 'footage'))), h('span', {}, 'waiting for approval'))));
  return sec;
}

// Manual entry (unchanged from before, now dated in Central time).
function logForm(me: Person, mine: { id: string; title: string }[], t0: string, refresh: (msg?: string) => void): HTMLElement {
  // Labels above, error under the hours field (F14).
  const date = field('Date', h('input', { type: 'date', value: t0, max: t0 }) as HTMLInputElement);
  const n = field('Hours', h('input', { type: 'number', min: '0.25', max: '24', step: '0.25' }) as HTMLInputElement, 'In quarter hours, e.g. 2.5');
  const job = field('Job', h('select', {}, h('option', { value: '' }, 'No ticket'),
    ...mine.map((t) => h('option', { value: t.id }, t.title))) as HTMLSelectElement);
  const note = field('What you did', h('input', { type: 'text', maxlength: '200', autocapitalize: 'sentences' }) as HTMLInputElement);
  const add = h('button', { type: 'button', class: 'btn', onclick: (async () => {
    const v = Number(n.input.value);
    if (!v || v <= 0 || v > 24) { n.error('Enter hours between 0.25 and 24.'); return; }
    n.error(null);
    const err = await logHours(me.id, date.input.value, v, note.input.value.trim(), job.input.value || null);
    if (err) { n.error(err); return; }
    week = mondayOf(date.input.value); // show the week the entry went into
    refresh(`Logged ${v}h.`);
  }) as EventListener }, 'Log hours');
  return h('details', { class: 'fold section', id: 'sec-log' }, h('summary', {}, 'Log hours by hand'),
    h('div', { class: 'form mt8' }, h('div', { class: 'grid2' }, date.el, n.el), job.el, note.el, h('div', {}, add)));
}

function statementsView(list: Statement[] | null): HTMLElement {
  return h('section', { class: 'section', id: 'sec-statements' }, h('h3', {}, 'Pay statements'),
    !list ? h('p', { class: 'empty' }, "Couldn't load your statements.")
      : !list.length ? h('p', { class: 'empty' }, 'No pay statements yet. They show here once Zuhayr closes a pay period.')
        : h('div', { class: 'list' }, ...list.map((s) => h('div', { class: 'row' },
          h('div', { class: 'grow' }, h('b', {}, range(s.start_date, s.end_date)), h('div', { class: 'meta' }, hrs(s.hours))),
          h('b', {}, money(s.amount)),
          h('span', { class: s.status === 'paid' ? 'chip st-paid' : 'chip st-approved' },
            s.status === 'paid' ? 'Paid ' + (s.paid_at ? shortDate(s.paid_at) : '') : 'Not paid yet')))));
}
