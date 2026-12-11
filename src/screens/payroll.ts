// Payroll (0022): pay periods. Zuhayr adds a period, closes it when it ends (approved hours
// become pay lines per person), exports a CSV, and marks it paid (everyone or one person).
// Partner sees it read only, and only with partner_money on (the tab is hidden otherwise
// and RLS returns no rows either way). Crew never see this.
import { h } from '../lib/dom';
import { listPeople } from '../lib/admin';
import { addDays, addPeriod, centralToday, closePeriod, deletePeriod, lines, markPaid, mondayOf, periods, preview, range, reopenPeriod, type Line, type Period, type Preview } from '../lib/pay';
import type { Ctx } from '../modules/types';
import { money, shortDate } from './fmt';
import '../styles/pay.css';

const STATUS: Record<Period['status'], string> = { open: 'Open', closed: 'Closed, not paid', paid: 'Paid' };
const hrs = (n: number) => `${Math.round(n * 100) / 100}h`;

export async function payrollScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  const owner = me.role === 'owner';
  const [list, people] = await Promise.all([periods(), listPeople()]);
  const root = h('div', {}, h('h2', {}, 'Payroll'));
  if (!list) return (root.append(h('p', { class: 'empty' }, "Couldn't load pay periods. Pull down to try again.")), root);

  const open = list.filter((p) => p.status === 'open');
  const [all, previews] = await Promise.all([
    lines(list.filter((p) => p.status !== 'open').map((p) => p.id)),
    Promise.all(open.map((p) => preview(p.id))),
  ]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? 'Unknown';
  const t0 = centralToday();

  if (owner) root.append(newPeriodForm(list, refresh));
  else root.append(h('p', { class: 'muted' }, 'Read only.'));

  if (!list.length) {
    root.append(h('p', { class: 'empty' }, owner ? 'No pay periods yet. Add the first one above.' : 'No pay periods yet.'));
    return root;
  }
  const act = (label: string, fn: () => Promise<string | null>, ok: string, ask?: string, primary = false) =>
    h('button', { type: 'button', class: 'btn small' + (primary ? ' primary' : ''), onclick: (async (ev: Event) => {
      if (ask && !confirm(ask)) return;
      (ev.currentTarget as HTMLButtonElement).disabled = true;
      refresh((await fn()) ?? ok);
    }) as EventListener }, label);

  root.append(h('div', { class: 'list', id: 'sec-periods' }, ...list.map((p) => {
    const title = range(p.start_date, p.end_date);
    const head = h('div', { class: 'row-line' }, h('b', {}, title),
      h('span', { class: 'chip ' + (p.status === 'paid' ? 'st-paid' : p.status === 'closed' ? 'st-approved' : 'st-open') }, STATUS[p.status]));
    const card = h('div', { class: 'job period' }, head, p.note ? h('div', { class: 'meta muted' }, p.note) : null);

    if (p.status === 'open') {
      const pv = previews[open.indexOf(p)];
      const ended = p.end_date < t0;
      const total = pv.reduce((s, r) => s + r.amount, 0);
      const waiting = pv.reduce((s, r) => s + r.pending_hours, 0);
      put(card, h('div', { class: 'meta muted mt8' }, ended ? 'Ended. Ready to close.' : `Ends ${shortDate(p.end_date)}.`),
        previewTable(pv, nameOf),
        waiting ? h('p', { class: 'meta warn mt8' }, `${hrs(waiting)} in these dates still waiting for approval (Pay tab). Closing leaves them out.`) : null,
        h('p', { class: 'meta muted mt8' }, 'Closing takes approved hours up to the end date that are not in an earlier period, and locks their rate.'),
        owner ? h('div', { class: 'actions mt8' },
          act('Close period', () => closePeriod(p.id), `${title} closed.`,
            `Close ${title}? ${money(total)} in approved hours becomes pay lines.`, ended),
          act('Delete', () => deletePeriod(p.id), 'Period deleted.', `Delete the period ${title}?`)) : null);
      return card;
    }

    const ls = (all ?? []).filter((l) => l.period_id === p.id);
    if (!all) return (card.append(h('p', { class: 'empty' }, "Couldn't load this period's lines.")), card);
    const byPerson = [...new Set(ls.map((l) => l.person_id))].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const total = ls.reduce((s, l) => s + l.amount, 0);
    const unpaid = ls.filter((l) => l.status === 'unpaid');
    put(card,
      byPerson.length ? h('div', { class: 'pay-table mt8' }, ...byPerson.map((pid) => {
        const mine = ls.filter((l) => l.person_id === pid);
        const paid = mine.every((l) => l.status === 'paid');
        const rates = [...new Set(mine.map((l) => money(l.rate) + '/h'))].join(', ');
        return h('div', { class: 'pay-row' },
          h('div', { class: 'grow' }, h('b', {}, nameOf(pid)), h('div', { class: 'meta muted' }, `${hrs(sum(mine, 'hours'))} · ${rates}`)),
          h('b', {}, money(sum(mine, 'amount'))),
          paid ? h('span', { class: 'chip st-paid' }, 'Paid' + (mine[0].paid_at ? ' ' + shortDate(mine[0].paid_at) : ''))
            : owner ? act('Mark paid', () => markPaid(p.id, pid), `${nameOf(pid)} marked paid.`, `Mark ${nameOf(pid)} paid ${money(sum(mine, 'amount'))}?`)
              : h('span', { class: 'chip st-approved' }, 'Not paid'));
      })) : h('p', { class: 'empty' }, 'No approved hours were in this period.'),
      h('div', { class: 'row-line mt8 pay-total' }, h('span', {}, `Total · ${hrs(sum(ls, 'hours'))}`), h('b', {}, money(total))),
      h('div', { class: 'actions mt8' },
        owner && unpaid.length ? act('Mark all paid', () => markPaid(p.id, null), `${title} marked paid.`,
          `Mark everyone in ${title} paid (${money(sum(unpaid, 'amount'))})?`, true) : null,
        ls.length ? h('button', { type: 'button', class: 'btn small', onclick: (() => downloadCsv(p, ls, nameOf)) as EventListener }, 'Export CSV') : null,
        owner && p.status === 'closed' && !ls.some((l) => l.status === 'paid')
          ? act('Reopen', () => reopenPeriod(p.id), `${title} reopened.`, `Reopen ${title}? Its pay lines are removed until you close it again.`) : null));
    return card;
  })));
  return root;
}

// append() without the nulls that optional parts return.
const put = (el: HTMLElement, ...xs: (Node | null)[]) => el.append(...xs.filter((x): x is Node => !!x));
const sum = (ls: Line[], k: 'hours' | 'amount') => ls.reduce((s, l) => s + l[k], 0);

function previewTable(pv: Preview[], nameOf: (id: string) => string): HTMLElement {
  const rows = pv.filter((r) => r.approved_hours > 0).sort((a, b) => nameOf(a.person_id).localeCompare(nameOf(b.person_id)));
  if (!rows.length) return h('p', { class: 'empty' }, 'No approved hours to pay yet.');
  return h('div', { class: 'pay-table mt8' }, ...rows.map((r) => h('div', { class: 'pay-row' },
    h('div', { class: 'grow' }, h('b', {}, nameOf(r.person_id)), h('div', { class: 'meta muted' }, hrs(r.approved_hours) + ' approved')),
    h('b', {}, money(r.amount)))),
    h('div', { class: 'row-line pay-total' }, h('span', {}, 'Total so far'), h('b', {}, money(rows.reduce((s, r) => s + r.amount, 0)))));
}

// Owner: add a period. Defaults to the week after the newest period, or last Mon–Sun.
function newPeriodForm(list: Period[], refresh: (msg?: string) => void): HTMLElement {
  const last = list[0];
  const start0 = last ? addDays(last.end_date, 1) : addDays(mondayOf(centralToday()), -7);
  const start = h('input', { type: 'date', value: start0, 'aria-label': 'Start date' }) as HTMLInputElement;
  const end = h('input', { type: 'date', value: addDays(start0, 6), 'aria-label': 'End date' }) as HTMLInputElement;
  const note = h('input', { type: 'text', maxlength: '200', placeholder: 'Note (optional)', 'aria-label': 'Note' }) as HTMLInputElement;
  const msg = h('p', { class: 'msg' });
  start.onchange = () => { if (start.value) end.value = addDays(start.value, 6); };
  const add = h('button', { type: 'button', class: 'btn', onclick: (async () => {
    if (!start.value || !end.value || end.value < start.value) { msg.className = 'msg err'; msg.textContent = 'Pick a start and an end on or after it.'; return; }
    refresh((await addPeriod(start.value, end.value, note.value.trim())) ?? `Period ${range(start.value, end.value)} added.`);
  }) as EventListener }, 'Add period');
  return h('details', { class: 'fold section', id: 'sec-new', open: !list.some((p) => p.status === 'open') },
    h('summary', {}, 'New pay period'),
    h('div', { class: 'stack mt8' }, h('div', { class: 'grid2' }, start, end), note, add, msg));
}

// CSV built in the browser and downloaded; nothing is sent anywhere.
function downloadCsv(p: Period, ls: Line[], nameOf: (id: string) => string): void {
  const cell = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['Period start', 'Period end', 'Name', 'Hours', 'Rate', 'Amount', 'Status', 'Paid on'],
    ...ls.slice().sort((a, b) => nameOf(a.person_id).localeCompare(nameOf(b.person_id))).map((l) => [
      p.start_date, p.end_date, nameOf(l.person_id), l.hours, l.rate.toFixed(2), l.amount.toFixed(2),
      l.status === 'paid' ? 'Paid' : 'Not paid', l.paid_at ? new Date(l.paid_at).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }) : '']),
    ['', '', 'Total', sum(ls, 'hours'), '', sum(ls, 'amount').toFixed(2), '', '']];
  const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `payroll-${p.start_date}-to-${p.end_date}.csv` }) as HTMLAnchorElement;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
