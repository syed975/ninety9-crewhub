// Pay: hours by person and week with status, approve / paid / needs footage, hourly rates.
// Owner edits. Partner reads only when settings.partner_money is on (shell hides the tab
// otherwise, and RLS blocks the data either way). Crew never see this.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { listPeople, payLines, rateOn, rates, setPayStatus, setRate, type PayLine, type PayStatus } from '../lib/admin';
import { today } from '../lib/data';
import { money, shortDate, weekOf } from './fmt';

const STATUS: Record<PayStatus, string> = { pending: 'Pending', approved: 'Approved', paid: 'Paid', footage: 'Needs footage' };

export async function payScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const owner = me.role === 'owner';
  const from = new Date(Date.now() - 56 * 864e5).toISOString().slice(0, 10); // last 8 weeks
  const [people, lines, allRates] = await Promise.all([listPeople(), payLines(from), rates()]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? 'Unknown';
  const lineRate = (l: PayLine) => l.rate_at_time ?? rateOn(allRates, l.person_id, l.date);

  // Group: person -> week -> lines
  const groups = new Map<string, PayLine[]>();
  for (const l of lines) {
    const k = l.person_id + '|' + weekOf(l.date);
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    const [pa, wa] = a.split('|'); const [pb, wb] = b.split('|');
    return wb.localeCompare(wa) || nameOf(pa).localeCompare(nameOf(pb));
  });

  const act = (ls: PayLine[], s: PayStatus) => h('button', { type: 'button', class: 'btn small', onclick: (async () => {
    const err = await setPayStatus(ls, s, allRates);
    refresh(err ?? `${ls.length} ${ls.length === 1 ? 'entry' : 'entries'}: ${STATUS[s]}.`);
  }) as EventListener }, s === 'approved' ? 'Approve' : s === 'paid' ? 'Mark paid' : s === 'footage' ? 'Needs footage' : 'Back to pending');

  const card = (k: string) => {
    const ls = groups.get(k)!;
    const [pid, week] = k.split('|');
    const total = ls.reduce((s, l) => s + l.hours, 0);
    const pay = ls.reduce((s, l) => s + l.hours * (lineRate(l) ?? 0), 0);
    const notPaid = ls.filter((l) => l.status !== 'paid');
    return h('div', { class: 'job' },
      h('div', { class: 'row-line' }, h('b', {}, nameOf(pid)), h('span', { class: 'meta muted' }, 'Week of ' + shortDate(week))),
      h('div', { class: 'meta muted' }, `${total}h · ${money(pay)}`),
      h('div', { class: 'list mt8' }, ...ls.map((l) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, `${shortDate(l.date)} · ${l.hours}h`, l.note ? h('div', { class: 'meta' }, l.note) : null),
        h('span', { class: l.status === 'paid' ? 'chip' : 'chip on' }, STATUS[l.status]),
        owner && l.status !== 'paid' ? act([l], l.status === 'approved' ? 'paid' : 'approved') : null))),
      owner && notPaid.length > 1 ? h('div', { class: 'actions mt8' },
        notPaid.some((l) => l.status !== 'approved') ? act(notPaid.filter((l) => l.status !== 'approved'), 'approved') : null,
        act(notPaid, 'paid'), act(notPaid, 'footage')) : null,
    );
  };

  // Rates (owner sets; new rate applies from the chosen date, old hours keep their locked rate)
  const crew = people.filter((p) => p.active && p.role !== 'owner');
  const rateRow = (pid: string, name: string) => {
    const cur = rateOn(allRates, pid, today());
    if (!owner) return h('div', { class: 'row' }, h('div', { class: 'grow' }, name), h('span', {}, cur == null ? 'No rate' : money(cur) + '/h'));
    const amt = h('input', { type: 'number', min: '0', step: '0.5', placeholder: '$/h', value: cur == null ? '' : String(cur), 'aria-label': 'Hourly rate for ' + name }) as HTMLInputElement;
    const save = h('button', { type: 'button', class: 'btn small', onclick: (async () => {
      const n = Number(amt.value);
      if (!amt.value || !(n >= 0)) return refresh('Enter a rate.');
      const err = await setRate(pid, n, today());
      refresh(err ?? `${name}: ${money(n)}/h from today.`);
    }) as EventListener }, 'Save');
    return h('div', { class: 'row' }, h('div', { class: 'grow' }, name), amt, save);
  };

  return h('div', {},
    h('h2', {}, 'Pay'),
    owner ? null : h('p', { class: 'muted' }, 'Read only.'),
    h('div', { class: 'section' }, h('h3', {}, 'Hours, last 8 weeks'),
      keys.length ? h('div', { class: 'list' }, ...keys.map(card)) : h('p', { class: 'empty' }, 'No hours logged.')),
    h('div', { class: 'section', id: 'sec-rates' }, h('h3', {}, 'Hourly rates'), // Home → Set pay rate (0049)
      crew.length ? h('div', { class: 'list' }, ...crew.map((p) => rateRow(p.id, p.name))) : h('p', { class: 'empty' }, 'No crew yet. Add people on the People page.')),
  );
}
