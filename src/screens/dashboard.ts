// Command: Zuhayr's home screen (the Command Center essentials, from CrewHub data).
// Phone first: "Needs you" (things waiting on him, each opens where it gets done), today's
// shoots, the next 7 days, the numbers, then folded: edits due, past jobs, new ticket, sync.
// Sales and pipeline stay in the Command Center artifact for now (module "sales" is a stub).
// Owner only: pay owed is money, and RLS returns nothing to anyone else anyway.
import { h } from '../lib/dom';
import { cancelJob, clientNames, crewList, isOpenNow, listTickets, openNeeds, postJob, setShowTests, settings, today, type NewJob } from '../lib/data';
import { payLines, rateOn, rates } from '../lib/admin';
import { editQueue, shootsBetween, syncStatus, type ShootRow } from '../lib/hub';
import { setupNeed } from '../lib/syncsetup';
import { pendingClaimCount } from '../lib/claims';
import { payrollReady } from '../lib/pay';
import { waitingDecisions } from '../lib/office';
import { needsYou, plural } from './needs';
import type { Ctx } from '../modules/types';
import { dateTime, money, shortDate } from './fmt';
import { jobs, when } from './tickets';
import { openShoot } from '../lib/shootlink';
import { editStatus, shootStatus } from '../lib/status';
import { ago, weekday } from '../lib/when';
import { testRunBlock } from './crewpreview';

const COMMAND_CENTER = 'https://claude.ai/artifact/BCvK8WB89UtpNvqJ9xCytZ';

const SERVICES: [NewJob['service'], string][] = [
  ['video', 'Video shoot'], ['photo', 'Photo shoot'], ['both', 'Photo + video shoot'], ['design', 'Graphic design'], ['edit', 'Editing only'],
];

export async function commandScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  if (me.role !== 'owner') return h('p', { class: 'empty' }, 'Command is Zuhayr\'s page.');
  const t0 = today(), t3 = addDays(t0, 3), t7 = addDays(t0, 7);
  const from = addDays(t0, -56); // pay lines: last 8 weeks, same as Pay
  const [tickets, needs, crew, s, clients, shoots, sync, lines, allRates, edits, claims, payroll, decisions] = await Promise.all([
    listTickets(), openNeeds(), crewList(), settings(), clientNames(), shootsBetween(t0, t7), syncStatus(),
    payLines(from), rates(), editQueue(), pendingClaimCount(), payrollReady(), waitingDecisions(),
  ]);
  const real = tickets.filter((t) => !t.is_test);
  // Counts use current jobs only (0016 is_current, same rule as Slack). Past or undated open
  // jobs go in their own folded list below so Zuhayr can cancel them.
  const open = real.filter(isOpenNow);
  const past = jobs(real.filter((t) => t.status === 'open' && !isOpenNow(t)));
  const pending = lines.filter((l) => l.status === 'pending');
  const pendingHours = pending.reduce((a, l) => a + l.hours, 0);
  const owed = lines.filter((l) => l.status === 'approved').reduce((sum, l) => sum + l.hours * (l.rate_at_time ?? rateOn(allRates, l.person_id, l.date) ?? 0), 0);
  // Gauge rings: approved vs waiting hours, open vs all current tickets, due-soon vs all edits.
  const approvedHours = lines.filter((l) => l.status === 'approved').reduce((a, l) => a + l.hours, 0);
  const live = real.filter((t) => t.is_current !== false && (t.status === 'open' || t.status === 'grabbed')).length;
  const due = edits.filter((e) => e.due && e.due <= t7);
  const late = due.filter((e) => e.due! < t0);
  const first = (id: string | null) => crew.find((c) => c.id === id)?.name.split(' ')[0] ?? null;
  // Crew on a shoot: whoever holds its shoot ticket, plus anyone set on the shoot itself.
  const crewOn = (x: ShootRow) => [...new Set([
    ...real.filter((t) => t.shoot_id === x.id && t.part === 'shoot' && t.person_id).map((t) => first(t.person_id)),
    ...x.crew_ids.map(first),
  ].filter(Boolean))] as string[];
  const confirmed = shoots.filter((x) => x.status === 'scheduled');
  const noCrew = confirmed.filter((x) => x.day && x.day <= t3 && !crewOn(x).length);

  // Zuhayr's remote control (0052) on top. F49: remote_panel() is asked for once the block is on
  // screen, after Command's own reads, never alongside them.
  const rc = h('div', { class: 'rc-host' });
  const io = new IntersectionObserver((seen) => {
    if (!seen.some((x) => x.isIntersecting)) return;
    io.disconnect();
    void import('./remote').then((m) => m.mountRemote(ctx, rc));
  });
  io.observe(rc);
  const root = h('div', { class: 'command' }, rc,
    needsYou([
      // Today: decisions from the brain (Office, 0025) not answered yet.
      { n: decisions, text: `${plural(decisions, 'decision')} waiting (Today)`, go: () => ctx.go('office', 'decisions') },
      { n: claims, text: `${plural(claims, 'name claim')} to approve`, go: () => ctx.go('crewhub', 'approvals') },
      { n: needs.length, text: `crew ${plural(needs.length, 'request')} open`, go: () => ctx.go('crewhub', 'requests') },
      { n: pending.length, text: `hours ${plural(pending.length, 'entry', 'entries')} to approve (${pendingHours}h)`, go: () => ctx.go('pay') },
      { n: payroll, text: `pay ${plural(payroll, 'period')} ready to close`, go: () => ctx.go('payroll', 'periods') },
      { n: noCrew.length, text: `${plural(noCrew.length, 'shoot')} in the next 3 days with no crew`, go: () => ctx.go('shoots') },
      { n: late.length, text: `${plural(late.length, 'edit')} past due`, go: () => ctx.go('creative', 'queue') },
      { n: past.length, text: `past or undated ${plural(past.length, 'job')} still open`, go: () => ctx.go('dash', 'past') },
    ]));

  // Today: time, place, crew. Quoted = Tentative in Notion (crew don't see these).
  const today_ = shoots.filter((x) => x.day === t0);
  root.append(h('section', { class: 'section', id: 'sec-today' }, h('h3', {}, 'Today'),
    today_.length ? h('div', { class: 'list' }, ...today_.map((x) => {
      const names = crewOn(x);
      return h('button', { type: 'button', class: 'row day-row tap', onclick: (() => openShoot(ctx, x.id, 'dash')) as EventListener },
        h('span', { class: 'when' }, x.start_time || 'All day'),
        h('span', { class: 'grow' }, h('b', {}, x.title),
          h('span', { class: 'meta block' }, [x.place, x.clients?.name].filter(Boolean).join(' · ') || 'No place set'),
          h('span', { class: 'meta block' }, x.status === 'tentative' ? shootStatus(x.status) : names.length ? names.join(', ') : 'Needs crew')));
    })) : h('p', { class: 'empty' }, 'No shoots today.')));

  // Next 7 days, one line each.
  const week = shoots.filter((x) => x.day !== t0);
  root.append(h('section', { class: 'section', id: 'sec-week' }, h('h3', {}, 'Next 7 days'),
    week.length ? h('div', { class: 'compact' }, ...week.map((x) => {
      const names = crewOn(x);
      const tag = x.status === 'tentative' ? shootStatus(x.status) : names.length ? names.join(', ') : 'Needs crew';
      return h('button', { type: 'button', class: 'line tap', onclick: (() => openShoot(ctx, x.id, 'dash')) as EventListener },
        h('span', { class: 'when' }, x.day ? dayLabel(x.day) : 'No date'),
        h('span', { class: 'what' }, x.title),
        h('span', { class: tag === 'Needs crew' ? 'tag warn' : 'tag' }, tag));
    })) : h('p', { class: 'empty' }, 'Nothing else this week.')));

  // Numbers (owner only: pay owed is money; RLS returns nothing to anyone else anyway).
  root.append(h('section', { class: 'section', id: 'sec-numbers' }, h('h3', {}, 'Numbers'),
    h('div', { class: 'stats' },
      gauge(money(owed), 'pay owed (approved, not paid)', approvedHours / (approvedHours + pendingHours)),
      gauge(`${pendingHours}h`, `waiting for approval`, pendingHours / (approvedHours + pendingHours)),
      gauge(String(open.length), plural(open.length, 'open ticket'), open.length / live),
      gauge(String(due.length), `edits due in 7 days${late.length ? `, ${late.length} late` : ''}`, due.length / edits.length)),
    h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.go('pay')) as EventListener }, 'Open Pay')));

  if (due.length) {
    root.append(fold('edits', `Edits due (${due.length})`,
      h('div', { class: 'list' }, ...due.map((e) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, e.project), h('div', { class: 'meta' }, [e.people?.name, editStatus(e.status)].filter(Boolean).join(' · '))),
        h('span', { class: e.due! < t0 ? 'chip on' : 'chip' }, (e.due! < t0 ? 'Late · ' : 'Due ') + shortDate(e.due!)))))));
  }

  // Past or undated open jobs: hidden from the Hub and the counts. Cancel marks the open parts
  // cancelled (never deletes); parts someone holds are left alone.
  if (past.length) {
    root.append(fold('past', `Past or undated (${past.length})`,
      h('div', { class: 'list' }, ...past.map((j) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, j.title), h('div', { class: 'meta' }, `${j.client} · ${when(j.lead)}`)),
        h('button', { type: 'button', class: 'btn small', onclick: (async () => {
          if (!confirm(`Cancel ${j.title}?`)) return;
          refresh((await cancelJob(j.lead.group_id)) ?? `Cancelled: ${j.title}`);
        }) as EventListener }, 'Cancel'))))));
  }

  // New ticket, plus the test switch.
  const tog = h('input', { type: 'checkbox' }) as HTMLInputElement;
  tog.checked = Boolean(s?.show_test_tickets);
  tog.onchange = async () => { const err = await setShowTests(tog.checked); refresh(err ?? (tog.checked ? 'Test tickets visible to crew.' : 'Test tickets hidden.')); };
  root.append(fold('ticket', 'New ticket', ticketForm(clients, refresh),
    h('label', { class: 'cbx mt10' }, tog, 'Show test tickets to crew')));
  // v1 parity: preview a crew member's Home with test data (read only).
  root.append(fold('testrun', 'Test run as crew', testRunBlock(ctx, crew)));

  // Sync status: Notion, inbox, Slack (sync_state), and the latest errors (sync_log). Open when something failed.
  // Setup waiting on Zuhayr (F24) shows as "Needs setup" with the fix, not as an error.
  const realErrs = sync.errors.filter((e) => !setupNeed(e.source, e.message)).slice(0, 5);
  const syncBad = sync.state.some((x) => x.last_error && !setupNeed(x.source, x.last_error));
  root.append(fold('sync', syncBad ? 'Sync (error)' : 'Sync',
    sync.state.length ? h('div', { class: 'list' }, ...sync.state.map((x) => {
      const need = setupNeed(x.source, x.last_error);
      return h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, x.source),
          need ? h('div', { class: 'meta' }, `Needs setup: ${need.what}. ${need.fix}`)
            : x.last_error ? h('div', { class: 'meta' }, 'Error: ' + x.last_error.slice(0, 160)) : null),
        h('span', { class: x.last_error && !need ? 'chip on' : 'chip' }, need ? 'Setup' : x.last_synced ? dateTime(x.last_synced) : 'Never'));
    }))
      : h('p', { class: 'empty' }, 'No sync has run yet.'),
    realErrs.length ? h('div', { class: 'list mt8' }, ...realErrs.map((e) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, e.source), h('div', { class: 'meta' }, (e.message ?? '').slice(0, 200))),
      h('span', { class: 'meta' }, dateTime(e.at))))) : null));

  // Who's active (last sign-in)
  root.append(fold('crew', 'Crew last seen',
    h('div', { class: 'list' }, ...crew.filter((c) => c.active).map((c) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, c.name), h('div', { class: 'meta' }, c.role)),
      h('span', { class: 'meta' }, c.last_seen_at ? 'Seen ' + ago(c.last_seen_at) : 'Not signed in yet'))))));

  root.append(h('p', { class: 'meta muted mt10' }, 'Sales and pipeline are in the ',
    h('a', { href: COMMAND_CENTER, target: '_blank', rel: 'noopener' }, 'Command Center'), '.'));
  return root;
}

// A folded section with an id, so "Needs you" rows and links can open it (shell reveal()).
function fold(id: string, label: string, ...body: (Node | null)[]): HTMLElement {
  return h('details', { class: 'fold section', id: 'sec-' + id }, h('summary', {}, label), h('div', { class: 'mt8' }, ...body));
}
// "Sat 12"
const dayLabel = (d: string) => `${weekday(d)} ${Number(d.slice(8, 10))}`;

// A key number in a gauge ring (CSS only: classes f0..f10 set how full it is, no inline style).
const gauge = (big: string, label: string, frac: number) => {
  const f = Number.isFinite(frac) ? Math.round(Math.min(1, Math.max(0, frac)) * 10) : 0;
  return h('div', { class: 'stat gauge' }, h('i', { class: `ring f${f}`, 'aria-hidden': 'true' }), h('b', {}, big), h('span', {}, label));
};
function addDays(d: string, n: number): string { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); }

// Owner ticket form. A shoot with editing posts two parts (shoot + edit) so crew can grab
// the shoot, the edit, or both, exactly like v1.
function ticketForm(clients: string[], refresh: (msg?: string) => void): HTMLElement {
  const input = (type: string, ph: string, extra: Record<string, string> = {}) =>
    h('input', { type, placeholder: ph, 'aria-label': ph, ...extra }) as HTMLInputElement;
  const svc = h('select', { 'aria-label': 'Service' }, ...SERVICES.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const title = input('text', 'What is it (e.g. Sidra event)', { maxlength: '100' });
  const client = input('text', 'Client', { maxlength: '60', list: 'tk-clients' });
  const list = h('datalist', { id: 'tk-clients' }, ...clients.map((c) => h('option', { value: c })));
  const day = input('date', 'Shoot date'), start = input('text', 'Start (2 PM)', { maxlength: '12' }), end = input('text', 'End (4 PM)', { maxlength: '12' });
  const place = input('text', 'Where', { maxlength: '120' }), hours = input('number', 'Shoot hours', { min: '0', max: '24', step: '0.5' });
  const withEdit = h('input', { type: 'checkbox' }) as HTMLInputElement; withEdit.checked = true;
  const due = input('date', 'Due date'), editHours = input('number', 'Edit hours', { min: '0', max: '80', step: '0.5' });
  const note = input('text', 'What needs to be done', { maxlength: '240' });
  const isTest = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const msg = h('p', { class: 'msg' });

  const shootRow = h('div', { class: 'stack' }, day, h('div', { class: 'grid2' }, start, end), h('div', { class: 'grid2' }, place, hours));
  const editTog = h('label', { class: 'cbx' }, withEdit, 'Includes editing (posted as its own ticket)');
  const editRow = h('div', { class: 'grid2' }, due, editHours);
  const sync = () => {
    const shoot = ['video', 'photo', 'both'].includes(svc.value);
    shootRow.hidden = !shoot; editTog.hidden = !shoot; editRow.hidden = shoot && !withEdit.checked;
    editHours.placeholder = svc.value === 'design' ? 'Design hours' : 'Edit hours';
  };
  svc.onchange = () => { withEdit.checked = svc.value !== 'photo'; sync(); };
  withEdit.onchange = sync;
  sync();

  const post = h('button', { type: 'button', class: 'btn primary', onclick: (async (ev: Event) => {
    if (!title.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Give it a title.'; return; }
    if (!client.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Add the client so crew can find it.'; return; }
    (ev.currentTarget as HTMLButtonElement).disabled = true;
    const err = await postJob({
      service: svc.value as NewJob['service'], title: title.value.trim().slice(0, 100), client: client.value.trim(),
      note: note.value.trim(), day: day.value, start: start.value.trim(), end: end.value.trim(), place: place.value.trim(),
      hours: Number(hours.value) || 0, withEdit: withEdit.checked, due: due.value, editHours: Number(editHours.value) || 0,
      isTest: isTest.checked,
    });
    refresh(err ?? 'Ticket posted.');
  }) as EventListener }, 'Post ticket');

  return h('div', { class: 'stack' }, svc, title, client, list, shootRow, editTog, editRow, note,
    h('label', { class: 'cbx' }, isTest, 'Test ticket (crew only see it when testing is on)'), post, msg);
}
