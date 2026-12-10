// Hours: log time, see this month's total and your estimated pay.
// Pay numbers come from my_pay_summary(), which only ever returns your own totals.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { deleteHours, listTickets, logHours, monthStart, myHours, myPay, today } from '../lib/data';

const usd = (n: number) => '$' + (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

export async function hoursScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const [rows, pay, tickets] = await Promise.all([myHours(me.id, monthStart()), myPay(), listTickets()]);
  const mine = tickets.filter((t) => t.person_id === me.id);

  const date = h('input', { type: 'date', value: today(), 'aria-label': 'Date' }) as HTMLInputElement;
  const hrs = h('input', { type: 'number', min: '0.25', max: '24', step: '0.25', placeholder: 'Hours', 'aria-label': 'Hours' }) as HTMLInputElement;
  const job = h('select', { 'aria-label': 'Job' }, h('option', { value: '' }, 'No ticket'),
    ...mine.map((t) => h('option', { value: t.id }, t.title))) as HTMLSelectElement;
  const note = h('input', { type: 'text', maxlength: '200', placeholder: 'What you did', 'aria-label': 'Note' }) as HTMLInputElement;
  const msg = h('p', { class: 'msg' });
  const add = h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
    const n = Number(hrs.value);
    if (!n || n <= 0 || n > 24) { msg.className = 'msg err'; msg.textContent = 'Enter hours between 0.25 and 24.'; return; }
    const err = await logHours(me.id, date.value, n, note.value.trim(), job.value || null);
    refresh(err ?? `Logged ${n}h.`);
  }) as EventListener }, 'Log hours');

  const stats = pay ? h('div', { class: 'stats' },
    h('div', { class: 'stat' }, h('b', {}, `${Number(pay.hours_total)}h`), h('span', {}, 'this month')),
    h('div', { class: 'stat' }, h('b', {}, pay.rate == null ? '—' : usd(Number(pay.est_pay))), h('span', {}, pay.rate == null ? 'rate not set yet' : 'estimated pay')),
    h('div', { class: 'stat' }, h('b', {}, usd(Number(pay.paid))), h('span', {}, 'paid')),
  ) : null;

  return h('div', {},
    h('h2', {}, 'Hours'),
    stats,
    h('p', { class: 'muted' }, "Pay is an estimate from the hours you log. Zuhayr's records are final. Only you and Zuhayr see your pay."),
    h('div', { class: 'stack section' }, h('div', { class: 'grid2' }, date, hrs), job, note, add, msg),
    h('h3', {}, 'This month'),
    rows.length ? h('div', { class: 'list' }, ...rows.map((r) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, `${Number(r.hours)}h`), ' ', r.note ?? '',
        h('div', { class: 'meta' }, new Date(r.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }))),
      h('button', { type: 'button', class: 'btn small', onclick: (async () => {
        const err = await deleteHours(r.id); refresh(err ?? 'Removed.');
      }) as EventListener }, 'Remove'),
    ))) : h('p', { class: 'empty' }, 'No hours logged this month.'),
  );
}
