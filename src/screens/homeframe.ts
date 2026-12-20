// Home frame: "Now, Next, Needs you" (Slate design package, layout/roles.html). Same frame for
// every role, content by role:
//   1 glance header   date · Synced / Offline · saved · "Morning, {first}" · avatar → Me
//   2 hero            crew: my next shoot · owner: today across the team · partner: next delivery
//   3 three shortcuts
//   4 Needs you       max 3 rows by urgency (late → today → asks → new), "See all (n)" opens the rest
//   5 context block   week strip (crew, owner; owner sees booked $) or edit queue (partner)
//   6 smart button    pinned above the tab bar on phones (crew follows the day, see smartCrew())
// Data: home_dashboard() (0030) plus home_frame() (0033) in d.frame. Money: the server sends
// booked $ to the owner only; this file only draws what it gets. The rest of Home's cards draw
// under the frame (homepage.ts), so nothing that was on Home is lost.
import { h } from '../lib/dom';
import { grabTicket } from '../lib/data';
import type { HomeData } from '../lib/home';
import { checkIn, respondOffer } from '../lib/shoots';
import { QUEUED } from '../lib/outbox';
import { clockIn } from '../lib/pay';
import { boardGotIt } from '../lib/notify';
import { openShoot } from '../lib/shootlink';
import { centralAt, centralHour, countdown, day, dayLong, plusDays, todayCentral, weekday } from '../lib/when';
import { fetchHome } from '../lib/home';
import { ask } from '../lib/ask';
import { undoable } from '../lib/undo';
import type { Ctx } from '../modules/types';
import { plural } from './needs';
import { editStatus, shootStatus } from '../lib/status';
import { isLate, setTaskDone } from '../lib/tasks';
import { setupNeeds } from '../lib/syncsetup';
import { ackTicket } from '../lib/crewflow';
import { doneUploading } from '../lib/mega';
import { logHours } from '../lib/data';
import { confirmCall } from '../lib/shoots';
import { megaAppHint, megaNote } from './megastep';
import { askRows } from './onboardasks';
import { feedRows, isAgentAsk } from './feedneeds';
import '../styles/crewflow.css';
import '../styles/megastep.css';
import '../styles/agentasks.css';
import { crewBriefNeeds, dayOfBrief, ownerBriefNeeds } from './briefhome';

export type Act = (fn: () => Promise<string | null>, ok: string) => Promise<void>;

/** Cards the frame draws itself, so homepage.ts leaves them out below. */
export function folded(d: HomeData): string[] {
  return d.role === 'crew' ? ['next'] : [];
}

// ---------------------------------------------------------------- small helpers

const DAY_MS = 86400e3;
// Dates come from the one Central-time formatter (src/lib/when.ts).
const addDays = plusDays;
const dayLabel = (iso: string, today: string) => day(iso, today);
const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');

function laterBtn(label: string, run: (b: HTMLElement) => void): HTMLElement {
  return h('button', { type: 'button', class: 'btn small', onclick: ((e: Event) => { const b = e.currentTarget as HTMLButtonElement; b.disabled = true; run(b); }) as EventListener }, label);
}
function tap(label: string, onclick: () => void, cls = 'btn small'): HTMLElement {
  return h('button', { type: 'button', class: cls, onclick: ((e: Event) => { (e.currentTarget as HTMLButtonElement).disabled = true; onclick(); }) as EventListener }, label);
}
function go(label: string, onclick: () => void, cls = 'btn small'): HTMLElement {
  return h('button', { type: 'button', class: cls, onclick: onclick as EventListener }, label);
}
/** A reversible tap on a row (accept, Got it): the row goes at once with "<msg> · Undo"; the
 *  call goes out when the Undo window closes, then Home reloads quietly (src/lib/undo.ts). */
export function later(ctx: Ctx, btn: HTMLElement, rowSel: string, msg: string, commit: () => Promise<string | null>): void {
  const row = btn.closest<HTMLElement>(rowSel) ?? btn;
  undoable(msg, {
    apply: () => { row.hidden = true; },
    revert: () => { row.hidden = false; (btn as HTMLButtonElement).disabled = false; },
    commit,
    after: (err) => { if (!err) void fetchHome(ctx.me.id, ctx.me.role).then(() => ctx.refresh()); },
  });
}
/** Accept an offer: undoable. "This offer has run out" puts the row back with that message. */
export const acceptOffer = (ctx: Ctx, btn: HTMLElement, rowSel: string, o: { offer_id: string; title: string }) =>
  later(ctx, btn, rowSel, `It's yours: ${o.title}`, async () => { const [e, r] = await respondOffer(o.offer_id, true); return e ?? (r === 'accepted' ? null : 'This offer has run out.'); });
/** Decline can't be undone (it goes back to Zuhayr to offer again): ask once. */
export async function declineOffer(act: Act, o: { offer_id: string }): Promise<void> {
  if (await ask('Decline this shoot?', 'Decline', 'It goes back to Zuhayr to offer to someone else.')) void act(async () => (await respondOffer(o.offer_id, false))[0], 'Declined.');
}
/** Maps link for an address: Apple Maps on iPhone/iPad/Mac, Google Maps elsewhere. */
const mapsUrl = (place: string) => (/iPhone|iPad|Macintosh/.test(navigator.userAgent)
  ? 'https://maps.apple.com/?q=' : 'https://www.google.com/maps/search/?api=1&query=') + encodeURIComponent(place);
const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ block: 'start' });

// ---------------------------------------------------------------- 1. glance header

export function glance(d: HomeData | null, ctx: Ctx, offline: boolean): HTMLElement {
  const first = d?.first || ctx.me.name.split(' ')[0];
  const hour = centralHour();
  const hi = hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';
  const role = ctx.me.role === 'owner' ? 'Owner' : ctx.me.role === 'partner' ? 'Production' : null;
  const sync = !d ? h('span', { class: 'faint' }, 'Loading')
    : offline || !navigator.onLine ? h('span', { class: 'gl-sync warn' }, 'Offline · saved')
      : h('span', { class: 'gl-sync ok' }, 'Synced');
  return h('div', { class: 'glance' },
    h('div', { class: 'gl-text' },
      h('p', { class: 'gl-meta' }, dayLong(todayCentral()), ' · ', sync, role ? ` · ${role}` : null),
      h('p', { class: 'gl-hi disp' }, `${hi}, `, h('span', { class: 'home-first' }, first))),
    h('button', { type: 'button', class: 'gl-av', 'aria-label': 'Me', onclick: (() => ctx.go('me')) as EventListener }, (first[0] || '?').toUpperCase()));
}

// ---------------------------------------------------------------- 2 + 3. hero and shortcuts

function crewHero(d: HomeData, ctx: Ctx, act: Act): HTMLElement[] {
  const n = d.next;
  // Editors (editing / design only) don't shoot: with no shoot booked, the hero is their next
  // edit, not "No shoots booked. Grab a job" (F24).
  const e = !n && d.editor ? (d.edits?.list ?? [])[0] : undefined;
  if (e) {
    const late = !!e.due && e.due < d.today;
    return [h('section', { class: 'card hero', id: 'sec-hero' },
      h('div', { class: 'hero-top' },
        h('span', { class: 'klbl hero-lbl' + (late || e.due === d.today ? ' live' : '') }, 'Next edit'),
        h('span', { class: late ? 'chip dg' : e.status === 'In review' ? 'chip wn' : 'chip in' }, late ? 'Late' : editStatus(e.status))),
      h('button', { type: 'button', class: 'hero-title disp', onclick: (() => ctx.go('edits')) as EventListener }, e.title),
      h('p', { class: 'hero-big disp' }, e.due ? (late ? 'Due ' + dayLabel(e.due, d.today).replace(/^(Yesterday)$/, 'yesterday') : 'Due ' + dayLabel(e.due, d.today).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase())) : 'No due date'),
      h('p', { class: 'hero-sub muted' }, [`${d.edits?.n ?? 1} ${plural(d.edits?.n ?? 1, 'edit')} on you`, e.revisions ? `${e.revisions} ${plural(e.revisions, 'revision')}` : null].filter(Boolean).join(' · '))),
      shortcuts([['My edits', () => ctx.go('edits')], ['To edit', () => ctx.go('jobs', 'edit')], ['Hours', () => ctx.go('hours')]])];
  }
  if (!n) {
    return [h('section', { class: 'card hero', id: 'sec-hero' },
      h('p', { class: 'klbl hero-lbl' }, 'Next shoot'),
      h('p', { class: 'hero-big disp' }, 'No shoots booked.'),
      h('p', { class: 'muted' }, 'Grab a job and it shows here.'),
      h('div', { class: 'actions mt8' }, go('Grab a job', () => ctx.go('jobs'), 'btn')))];
  }
  const m = d.frame?.mine?.shoot_id === n.shoot_id ? d.frame.mine : null;
  const target = centralAt(n.day, n.call_time ?? n.start_time) ?? (n.starts_at ? Date.parse(n.starts_at) : null);
  const mins = target === null ? null : Math.round((target - Date.now()) / 60000);
  const live = mins !== null && mins > 0 && mins < 60;
  const when = mins !== null && mins > 0 && mins < 12 * 60 ? countdown(target, Date.now()) : dayLabel(n.day, d.today);
  const status = n.checked_in_at ? h('span', { class: 'chip ok' }, 'Checked in') : n.is_today ? h('span', { class: 'chip in' }, 'Today') : h('span', { class: 'chip ok' }, shootStatus('scheduled', true));
  const big = n.call_time ?? n.start_time ?? 'Time TBD';
  const sub = [n.place, m?.hours ? `${m.hours} hrs` : null, n.crew.length ? 'with ' + n.crew.join(', ') : 'just you so far'].filter(Boolean).join(' · ');
  const hero = h('section', { class: 'card hero', id: 'sec-hero' },
    h('div', { class: 'hero-top' }, h('span', { class: 'klbl hero-lbl' + (live ? ' live' : '') }, `Next shoot · ${when}`), status),
    h('button', { type: 'button', class: 'hero-title disp', onclick: (() => openShoot(ctx, n.shoot_id, 'home')) as EventListener }, n.title),
    h('p', { class: 'hero-big disp' }, n.call_time ? big : big),
    h('p', { class: 'hero-sub' }, n.call_time ? `Call ${n.call_time}${n.start_time ? ' · start ' + n.start_time : ''}` : n.start_time ? `Start ${n.start_time}` : ''),
    h('p', { class: 'hero-sub muted' }, sub),
    n.place ? h('p', { class: 'hero-maps' },
      h('a', { href: 'https://maps.apple.com/?q=' + encodeURIComponent(n.place), target: '_blank', rel: 'noopener' }, 'Apple Maps'), ' · ',
      h('a', { href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(n.place), target: '_blank', rel: 'noopener' }, 'Google Maps')) : null,
    n.is_today ? h('div', { class: 'actions mt8' }, d.clock ? h('span', { class: 'chip ok' }, 'Clocked in')
      : tap('Clock in', () => void act(async () => { const r = await clockIn(ctx.me.id, n.ticket_id); return r.error ?? (r.queued ? QUEUED : null); }, 'Clocked in.'), 'btn small')) : null);
  // Day-of (0044): today's or tomorrow's shoot gets parking, the gear out with me and Got it
  // on the call time, so the card is all I need on the way there.
  const x = d.flow?.dayof?.shoot_id === n.shoot_id ? d.flow.dayof : null;
  if (x) {
    const items = [
      x.parking ? h('li', {}, h('b', {}, 'Parking: '), x.parking) : null,
      x.gear.length ? h('li', {}, h('b', {}, 'Bring: '), x.gear.join(', ')) : null,
    ].filter(Boolean) as HTMLElement[];
    if (items.length) hero.append(h('ul', { class: 'do-list' }, ...items));
    if (!x.confirmed && (n.call_time || n.start_time)) {
      hero.append(h('div', { class: 'actions mt8' }, laterBtn(`Got it: call ${n.call_time ?? n.start_time}`, (b) =>
        later(ctx, b, '.actions', 'Call time confirmed.', async () => { const r = await confirmCall(ctx.me.id, n.shoot_id, x.call_key); return r.error ?? null; }))));
    }
  }
  // Job brief (0048): its top 3 lines and Full brief.
  hero.append(...dayOfBrief(ctx, d.briefs, n.shoot_id));
  const shots = m?.shots ?? null;
  return [hero, shortcuts([
    ['Call sheet', () => openShoot(ctx, n.shoot_id, 'home')],
    [shots === null ? 'Shot list' : `Shot list · ${shots}`, () => openShoot(ctx, n.shoot_id, 'home', 'shots')],
    ['Crew', () => openShoot(ctx, n.shoot_id, 'home', 'crew')],
  ])];
}

function ownerHero(d: HomeData, ctx: Ctx): HTMLElement[] {
  const today = (d.days ?? []).filter((x) => x.day === d.today && x.status === 'scheduled');
  const short = d.needs?.unstaffed ?? 0;
  const nextShoot = (d.days ?? []).find((x) => x.status === 'scheduled');
  const stat = (n: number, label: string) => h('div', { class: 'hero-stat' }, h('b', { class: 'disp' }, String(n)), h('span', {}, label));
  const hero = h('section', { class: 'card hero', id: 'sec-hero' },
    h('div', { class: 'hero-top' }, h('span', { class: 'klbl hero-lbl live' }, 'Today across the team'),
      short ? h('span', { class: 'chip wn' }, `${short} short`) : h('span', { class: 'chip ok' }, 'All crewed')),
    h('div', { class: 'hero-stats' },
      stat(today.length, plural(today.length, 'shoot') + ' today'),
      stat(d.crewnow?.on_today ?? 0, 'crew out'),
      stat(d.nums?.edits_due ?? 0, 'edits due, 7 days')),
    nextShoot ? h('button', { type: 'button', class: 'hero-sub hero-next', onclick: (() => openShoot(ctx, nextShoot.id, 'home')) as EventListener },
      'Next: ' + [nextShoot.title, nextShoot.day === d.today ? nextShoot.start_time : dayLabel(nextShoot.day, d.today), nextShoot.crew.join(' + ') || 'needs crew'].filter(Boolean).join(' · '))
      : h('p', { class: 'hero-sub muted' }, 'No shoots in the next 7 days.'));
  // F68: Remote instead of Schedule (Schedule is already in the bar; Remote isn't).
  return [hero, shortcuts([['Team', () => ctx.go('teamhub')], ['Remote', () => ctx.go('remote')], ['Money', () => ctx.go('teamhub', 'money')]])];
}

function partnerHero(d: HomeData, ctx: Ctx): HTMLElement[] {
  const v = d.frame?.delivery ?? null;
  const late = v?.due && v.due < d.today;
  const hero = v
    ? h('section', { class: 'card hero', id: 'sec-hero' },
      h('div', { class: 'hero-top' },
        h('span', { class: 'klbl hero-lbl' + (late || v.due === d.today ? ' live' : '') }, `Next delivery · ${v.due ? (late ? 'late' : 'due ' + dayLabel(v.due, d.today).toLowerCase()) : 'no due date'}`),
        h('span', { class: v.status === 'In review' ? 'chip wn' : late ? 'chip dg' : 'chip in' }, late ? 'Late' : editStatus(v.status))),
      h('button', { type: 'button', class: 'hero-title disp', onclick: (() => ctx.go('edits')) as EventListener }, v.title),
      h('p', { class: 'hero-big disp' }, v.due ? dayLabel(v.due, d.today) : 'No date'),
      h('p', { class: 'hero-sub muted' }, [`Cut by ${v.who}`, v.version ? `v${v.version}` : 'not sent yet'].join(' · ')))
    : h('section', { class: 'card hero', id: 'sec-hero' },
      h('p', { class: 'klbl hero-lbl' }, 'Next delivery'),
      h('p', { class: 'hero-big disp' }, 'Nothing due.'),
      h('p', { class: 'muted' }, 'No edits waiting in the queue.'));
  const watch = v?.review_link
    ? h('a', { class: 'btn small', href: v.review_link, target: '_blank', rel: 'noopener' }, 'Watch cut')
    : go('Watch cut', () => ctx.go('edits', 'review'));
  return [hero, h('div', { class: 'shortcuts' }, watch, go('Notes', () => ctx.go('edits', 'review')), go('Brief', () => ctx.go('creative', 'requests')))];
}

function shortcuts(list: [string, () => void][]): HTMLElement {
  return h('div', { class: 'shortcuts' }, ...list.map(([label, fn]) => go(label, fn)));
}

// ---------------------------------------------------------------- 4. Needs you

// quiet: listed in Needs you, but never takes the smart button over the day's steps ("Brief updated").
interface NeedRow { id?: string; wide?: boolean; quiet?: boolean; rank: number; chip: [string, string]; title: string; detail: string; actions: HTMLElement[]; more?: HTMLElement }

function crewNeeds(d: HomeData, ctx: Ctx, act: Act): NeedRow[] {
  const out: NeedRow[] = [];
  const soon = addDays(d.today, 2);
  for (const e of d.edits?.list ?? []) {
    if (!e.due || e.due > soon) continue;
    const late = e.due < d.today;
    out.push({ id: e.id, rank: late ? 0 : e.due === d.today ? 1 : 1.5, chip: [late ? 'Late' : e.due === d.today ? 'Today' : dayLabel(e.due, d.today).split(',')[0], late || e.due === d.today ? 'dg' : 'wn'],
      title: e.title, detail: `Edit · ${editStatus(e.status)}`, actions: [go('Open', () => ctx.go('edits'))] });
  }
  for (const x of d.deliv ?? []) {
    // Same edit already listed above (due soon): add "Review link not sent" to that row, not a second row.
    const dup = x.type === 'edit' ? out.find((r) => r.id === x.id) : undefined;
    if (dup) { dup.detail += ' · Review link not sent'; continue; }
    out.push({ rank: x.due && x.due < d.today ? 0 : 1.6, chip: [x.due && x.due < d.today ? 'Late' : x.due ? dayLabel(x.due, d.today).split(',')[0] : 'Link', 'wn'],
      title: x.title, detail: [x.what, x.type === 'edit' ? 'Review link not sent' : x.step].filter(Boolean).join(' · '), actions: [go('Upload', () => ctx.go(x.type === 'edit' ? 'edits' : 'deliv'))] });
  }
  for (const o of d.offers ?? []) {
    out.push({ rank: 2, chip: ['Offer', 'in'], title: o.title, detail: [o.day ? dayLabel(o.day, d.today) : null, o.start_time, `from ${o.offered_by ?? 'Zuhayr'}`].filter(Boolean).join(' · '),
      actions: [
        laterBtn('Accept', (b) => acceptOffer(ctx, b, '.nrow', o)),
        go('Decline', () => void declineOffer(act, o))] });
  }
  // Tasks (0036): mine, open. Late first, then by due date. Done is undoable.
  for (const t of (d.tasks ?? []).filter((x) => x.person_id === ctx.me.id && x.status === 'open')) {
    const late = isLate(t, d.today);
    out.push({ rank: late ? 0.5 : t.due === d.today ? 1.2 : t.due && t.due <= soon ? 1.7 : 2.05,
      chip: [late ? 'Late' : t.due === d.today ? 'Today' : t.due ? dayLabel(t.due, d.today).split(',')[0] : 'Task', late ? 'dg' : t.due && t.due <= soon ? 'wn' : 'in'],
      title: t.title, detail: ['Task', t.note?.split('\n')[0].slice(0, 60)].filter(Boolean).join(' · '),
      actions: [laterBtn('Done', (b) => later(ctx, b, '.nrow', `Done: ${t.title}`, () => setTaskDone(t.id, true)))] });
  }
  // Assigned by Zuhayr (0044): Got it tells him it's seen. Top of the list until tapped.
  for (const a of d.flow?.assigned ?? []) {
    out.push({ wide: true, rank: 0.3, chip: ['Assigned', 'wn'], title: a.title,
      detail: [`From ${a.by ?? 'Zuhayr'}`, a.day ? dayLabel(a.day, d.today) : a.due ? 'Due ' + dayLabel(a.due, d.today) : null, a.start_time, a.place].filter(Boolean).join(' · '),
      actions: [laterBtn('Got it', (b) => later(ctx, b, '.nrow', `Got it. ${a.by ?? 'Zuhayr'} sees you saw it.`, () => ackTicket(a.ticket_id))),
        go('Open', () => (a.shoot_id ? openShoot(ctx, a.shoot_id, 'home') : ctx.go('jobs')))] });
  }
  // After a shoot (0044): Open Raw (the exact folder), then Done uploading; then hours in one tap.
  for (const u of d.flow?.uploads ?? []) {
    if ((d.uploads ?? []).includes(u.ticket_id)) continue;
    out.push({ wide: true, rank: 0.8, chip: ['Upload', 'wn'], title: u.title,
      detail: [dayLabel(u.day, d.today), u.raw_url ? 'footage goes in Raw' : 'folder is being made'].join(' · '),
      actions: [u.raw_url ? h('a', { class: 'btn small primary', href: u.raw_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open Raw') : go('Details', () => openShoot(ctx, u.shoot_id, 'home')),
        laterBtn('Done uploading', (b) => later(ctx, b, '.nrow', 'Upload marked done. Zuhayr is told.', () => doneUploading(u.ticket_id))),
        ...(u.raw_url ? [megaNote(), megaAppHint()] : [])] }); // Raw only opens with the Ninety9 Crew share (0043)
  }
  for (const u of (d.flow?.uploads ?? []).filter((x) => !x.logged && x.hours > 0 && !d.clock)) {
    out.push({ wide: true, rank: 1.9, chip: ['Hours', 'in'], title: `${u.hours}h for ${u.title}`, detail: `${dayLabel(u.day, d.today)} · booked hours, Zuhayr approves`,
      actions: [laterBtn(`Log ${u.hours}h`, (b) => later(ctx, b, '.nrow', `Logged ${u.hours}h.`, () => logHours(ctx.me.id, u.day, u.hours, 'Booked hours', u.ticket_id))),
        go('Change', () => ctx.go('hours'))] });
  }
  out.push(...crewBriefNeeds(d.briefs, ctx));
  // Editors (editing / design only) don't set Availability (F62: Afan hit a dead button).
  if (d.frame?.avail && !d.editor) out.push({ rank: 2.1, chip: ['Empty', 'wn'], title: 'Set next week', detail: 'Availability is empty', actions: [go('Set', () => ctx.go('avail'))] });
  for (const p of d.posts?.list ?? []) {
    if (p.mine || p.got_it) continue;
    out.push({ rank: 2.2, chip: ['Post', 'in'], title: p.body.split('\n')[0].slice(0, 70), detail: `From ${p.by}`, actions: [laterBtn('Got it', (b) => later(ctx, b, '.nrow', 'Got it.', () => boardGotIt(p.id)))] });
  }
  const job = (d.jobs?.list ?? []).find((t) => !t.clash);
  if (job) out.push({ rank: 3, chip: ['New', 'in'], title: [job.title, job.day ? dayLabel(job.day, d.today).split(',')[0] : null, job.start_time].filter(Boolean).join(' · '),
    detail: `Open job · ${job.part}${job.est_hours ? ' · ' + job.est_hours + 'h' : ''}`, actions: [laterBtn('Grab', (b) => later(ctx, b, '.nrow', `It's yours: ${job.title}`, () => grabTicket(job.ticket_id, false)))] });
  return out;
}

function ownerNeeds(d: HomeData, ctx: Ctx): NeedRow[] {
  const n = d.needs;
  if (!n) return [];
  const rows: [number, number, [string, string], string, string, string, () => void][] = [
    [n.late_edits, 0, ['Late', 'dg'], `${n.late_edits} ${plural(n.late_edits, 'edit')} past due`, 'Edit queue', 'Open', () => ctx.go('creative', 'queue')],
    [n.unstaffed, 1, ['Gap', 'wn'], `${n.unstaffed} ${plural(n.unstaffed, 'shoot')} with no crew`, 'Next 3 days', 'Assign', () => ctx.go('shoots')],
    // With 0049 claims are rows in the Onboarding group below.
    [d.asks ? 0 : n.claims, 2, ['Claim', 'dg'], `${n.claims} ${plural(n.claims, 'sign-in')} to approve`, 'Name claims', 'Approve', () => ctx.go('crewhub', 'approvals')],
    [n.hours, 2, ['Hours', 'in'], `${n.hours} hour ${plural(n.hours, 'log')} to approve`, `${n.hours_h}h waiting`, 'Review', () => ctx.go('pay')],
    [n.requests, 2, ['Ask', 'in'], `${n.requests} crew ${plural(n.requests, 'request')}`, 'Ask Zuhayr', 'Reply', () => ctx.go('crewhub', 'requests')],
    [n.decisions, 2, ['Decide', 'in'], `${n.decisions} ${plural(n.decisions, 'decision')} waiting`, 'Office', 'Open', () => ctx.go('office', 'decisions')],
    [n.payroll, 2, ['Payroll', 'in'], `${n.payroll} pay ${plural(n.payroll, 'period')} ready`, 'Ready to close', 'Open', () => ctx.go('payroll', 'periods')],
    [d.intake?.n ?? 0, 3, ['New', 'in'], `${d.intake?.n ?? 0} new ${plural(d.intake?.n ?? 0, 'booking')}`, (d.intake?.list ?? []).map((x) => x.who).filter(Boolean).join(', ') || 'Booking intake', 'Open', () => ctx.go('booking')],
    [n.past, 3, ['Old', 'wn'], `${n.past} past ${plural(n.past, 'job')} still open`, 'Command', 'Open', () => ctx.go('dash', 'past')],
  ];
  // Setup waiting on Zuhayr (F24): calm, with the one-line fix. Real sync failures stay red in the header.
  const setup: NeedRow[] = setupNeeds(d.sync?.state ?? []).map((x) => ({ rank: 2.5, chip: ['Setup', 'in'] as [string, string],
    title: `Needs setup: ${x.what}`, detail: x.fix, actions: [go('Details', () => ctx.go('dash', 'sync'))] }));
  return [...rows.filter((r) => r[0] > 0).map(([, rank, chip, title, detail, label, fn]) => ({ rank, chip, title, detail, actions: [go(label, fn)] })), ...setup, ...ownerBriefNeeds(d.briefs, ctx, d.today), ...teamTaskNeeds(d, ctx)];
}

/** Zuhayr / Huzaifa: crew tasks that are late, and ones done in the last day (0036). */
function teamTaskNeeds(d: HomeData, ctx: Ctx): NeedRow[] {
  const team = (d.tasks ?? []).filter((t) => t.person_id !== ctx.me.id);
  const late = team.filter((t) => isLate(t, d.today));
  const done = team.filter((t) => t.status === 'done' && t.done_at && Date.now() - Date.parse(t.done_at) < DAY_MS);
  const first = (t: { who?: { name: string } | null }) => t.who?.name.split(' ')[0] ?? 'Someone';
  const open = () => void import('./jobs').then((m) => { m.jobsAt('all'); ctx.go('jobs', 'tasks'); });
  const out: NeedRow[] = [];
  if (late.length) out.push({ rank: 0.5, chip: ['Late', 'dg'], title: late.length === 1 ? `Task late: ${late[0].title}` : `${late.length} tasks late`,
    detail: [...new Set(late.map(first))].join(', '), actions: [go('Open', open)] });
  if (done.length) out.push({ rank: 3, chip: ['Done', 'ok'], title: done.length === 1 ? `${first(done[0])} finished: ${done[0].title}` : `${done.length} tasks done`,
    detail: done.length === 1 ? 'Last 24 hours' : [...new Set(done.map(first))].join(', '), actions: [go('See', open)] });
  return out;
}

function partnerNeeds(d: HomeData, ctx: Ctx, act: Act): NeedRow[] {
  const out: NeedRow[] = [];
  for (const e of d.creative?.list ?? []) {
    const late = !!e.due && e.due < d.today;
    if (e.status === 'In review') out.push({ rank: late ? 0 : 1.5, chip: ['Review', 'wn'], title: e.title, detail: `Edited by ${e.who}`, actions: [go('Review', () => ctx.go('edits', 'review'))] });
    else if (late) out.push({ rank: 0, chip: ['Late', 'dg'], title: e.title, detail: `Due ${dayLabel(e.due!, d.today).replace(/^(Today|Tomorrow|Yesterday)$/, (w) => w.toLowerCase())} · ${e.who}`, actions: [go('Nudge', () => ctx.go('creative', 'queue'))] });
  }
  const req = d.creative?.requests ?? 0;
  if (req) out.push({ rank: 2, chip: ['Ask', 'in'], title: `${req} creative ${plural(req, 'request')}`, detail: 'From the crew', actions: [go('Reply', () => ctx.go('creative', 'requests'))] });
  out.push(...crewNeeds({ ...d, edits: undefined, jobs: undefined, frame: d.frame ? { ...d.frame, avail: false } : null }, ctx, act));
  if (d.intake?.n) out.push({ rank: 3, chip: ['New', 'in'], title: `${d.intake.n} new ${plural(d.intake.n, 'booking')}`, detail: 'Booking intake', actions: [go('Open', () => ctx.go('booking'))] });
  out.push(...teamTaskNeeds(d, ctx));
  return out;
}

/**
 * F64: every agent ask (tasks agents sent, "New agent: X") as one card, "Agents need you (N)". Open
 * shows the rows under it, each with its own buttons. The server only sends open, not-snoozed asks
 * from the last 7 days (0076: older ones expire), so N is what's really waiting.
 */
function agentsCard(rows: NeedRow[]): NeedRow | null {
  if (!rows.length) return null;
  const sub = h('div', { class: 'nlist nsub', hidden: true }, ...rows.sort((a, b) => a.rank - b.rank).map((r) => h('div', { class: 'nrow' },
    h('span', { class: `chip ${r.chip[1]} nrow-chip` }, r.chip[0]),
    h('div', { class: 'nrow-t' }, h('b', {}, r.title), h('span', { class: 'faint' }, r.detail)),
    h('div', { class: 'nrow-a' }, ...r.actions))));
  const open = h('button', { type: 'button', class: 'btn small primary', 'aria-expanded': 'false' }, 'Open') as HTMLButtonElement;
  open.onclick = () => {
    sub.hidden = !sub.hidden;
    open.textContent = sub.hidden ? 'Open' : 'Hide';
    open.setAttribute('aria-expanded', String(!sub.hidden));
  };
  return { rank: 1.1, wide: true, chip: ['Agents', 'in'], title: `Agents need you (${rows.length})`,
    detail: [...new Set(rows.map((r) => r.title.replace(/^New agent: /, '')))].slice(0, 2).join(' · '), actions: [open], more: sub };
}

/** Zuhayr's Needs you lists: the main rows (agent asks as one card), onboarding steps, "not tickets yet". */
function ownerLists(d: HomeData, ctx: Ctx): { rows: NeedRow[]; ob: NeedRow[]; bk: NeedRow[] } {
  const feed = d.feed ?? [];
  const agents = agentsCard(feedRows(feed.filter(isAgentAsk), ctx, later));
  const rows = [...ownerNeeds(d, ctx), ...feedRows(feed.filter((n) => !isAgentAsk(n)), ctx, later), ...(agents ? [agents] : [])];
  // Every onboarding step that needs him, as one group (0049).
  const ob: NeedRow[] = askRows(d.asks ?? [], ctx, later).map((r, i) => ({ ...r, rank: i, wide: true }));
  // Grey tickets live on Schedule since 0065 (Zuhayr 12/13): Home keeps a count with a way there.
  // F62: they open in the Tickets screen's To-ticket inbox, which lists every one whatever its date.
  const nb = (d.proposals ?? []).length;
  const bk: NeedRow[] = nb ? [{ rank: 0, wide: true, chip: ['From texts', 'wn'], title: `${nb} not tickets yet`,
    detail: 'Make a ticket, a retainer or a meeting, or dismiss.',
    actions: [h('button', { type: 'button', class: 'btn small primary', onclick: (() => ctx.go('tickets', 'toticket')) as EventListener }, 'Open')] }] : [];
  return { rows, ob, bk };
}

function needsBlock(rows: NeedRow[], onboarding: NeedRow[] = [], book: NeedRow[] = []): HTMLElement {
  rows.sort((a, b) => a.rank - b.rank);
  const row = (r: NeedRow) => h('div', { class: 'nrow' + (r.wide ? ' wide' : '') },
    h('span', { class: `chip ${r.chip[1]} nrow-chip` }, r.chip[0]),
    h('div', { class: 'nrow-t' }, h('b', {}, r.title), h('span', { class: 'faint' }, r.detail)),
    h('div', { class: 'nrow-a' }, ...r.actions), r.more ?? null);
  const fold = (list: HTMLElement, all: NeedRow[], n: number) => all.length > n ? h('button', { type: 'button', class: 'linkbtn nmore', onclick: ((e: Event) => {
    list.replaceChildren(...all.map(row)); (e.currentTarget as HTMLElement).remove();
  }) as EventListener }, `See all (${all.length})`) : null;
  const list = h('div', { class: 'nlist' }, ...rows.slice(0, 3).map(row));
  // Zuhayr's onboarding steps (0049): their own group under the rest, in the server's order.
  // F68: two rows on Home (each has up to four buttons), the rest behind See all.
  const olist = h('div', { class: 'nlist' }, ...onboarding.slice(0, 2).map(row));
  const group = onboarding.length ? h('div', { class: 'ngroup', id: 'sec-onboarding-asks' },
    h('div', { class: 'nhead' }, h('h3', { class: 'klbl' }, 'Onboarding'), h('span', { class: 'chip in' }, String(onboarding.length)), h('span', { class: 'sp' }), fold(olist, onboarding, 2)),
    olist) : null;
  // Booking proposals (0052): "Add to schedule?", their own group, soonest first.
  const blist = h('div', { class: 'nlist' }, ...book.slice(0, 3).map(row));
  const bgroup = book.length ? h('div', { class: 'ngroup', id: 'sec-addschedule' },
    h('div', { class: 'nhead' }, h('h3', { class: 'klbl' }, 'Add to schedule?'), h('span', { class: 'chip in' }, String(book.length)), h('span', { class: 'sp' }), fold(blist, book, 3)),
    blist) : null;
  // F64: the header count and "See all (N)" count the same list: the rows above the groups. The
  // Onboarding and Add to schedule? groups show their own counts.
  return h('section', { class: 'nblock', id: 'sec-needsyou' },
    h('div', { class: 'nhead' }, h('h2', { class: 'klbl' }, 'Needs you'), rows.length ? h('span', { class: 'chip dg' }, String(rows.length)) : null, h('span', { class: 'sp' }), fold(list, rows, 3)),
    rows.length ? list : onboarding.length || book.length ? null : h('p', { class: 'ncaught muted' }, 'You\'re all caught up.'),
    bgroup, group);
}

// ---------------------------------------------------------------- 5. context block

function weekStrip(d: HomeData, ctx: Ctx): HTMLElement | null {
  let strip = d.frame?.strip ?? null;
  if (!strip && d.role === 'owner' && d.days) { // older server: count from the owner's 7 days
    strip = Array.from({ length: 7 }, (_, i) => { const day = addDays(d.today, i); return { day, n: d.days!.filter((x) => x.day === day).length }; });
  }
  if (!strip) return null;
  const total = strip.reduce((s, x) => s + x.n, 0);
  const right = d.role === 'owner' && typeof d.frame?.booked === 'number' ? `Booked ${money(d.frame.booked)}` : `${total} ${plural(total, 'shoot')}`;
  return h('section', { class: 'ctx', id: 'sec-thisweek' },
    h('div', { class: 'nhead' }, h('h2', { class: 'klbl' }, 'This week'), h('span', { class: 'sp' }), h('span', { class: 'faint' }, right)),
    h('div', { class: 'wstrip' }, ...strip.map((x) => {
      const wd = weekday(x.day), dn = Number(x.day.slice(8, 10));
      return h('button', { type: 'button', class: 'wk-day', 'aria-label': `${dayLong(x.day)}: ${x.n} ${plural(x.n, 'shoot')}`, onclick: (() => ctx.go('schedule')) as EventListener },
        h('span', { class: 'wk-d' }, wd),
        h('span', { class: 'wk-n' + (x.day === d.today ? ' today' : x.n ? ' on' : '') }, String(dn)),
        h('span', { class: 'wk-c' }, x.n ? String(x.n) : ''));
    })));
}

function editQueue(d: HomeData, ctx: Ctx): HTMLElement | null {
  const q = d.frame?.queue;
  if (!q) return null;
  const cell = (n: number, label: string, section: string) => h('button', { type: 'button', class: 'qcell', onclick: (() => ctx.go('creative', section)) as EventListener },
    h('b', { class: 'disp' }, String(n)), h('span', {}, label));
  return h('section', { class: 'ctx', id: 'sec-queue' },
    h('div', { class: 'nhead' }, h('h2', { class: 'klbl' }, 'Edit queue'), h('span', { class: 'sp' }), h('span', { class: 'faint' }, `${q.start + q.editing + q.review} open`)),
    h('div', { class: 'qgrid' }, cell(q.start, 'To start', 'queue'), cell(q.editing, 'Editing', 'queue'), cell(q.review, 'Review', 'queue'), cell(q.delivered, 'Delivered', 'queue')));
}

// ---------------------------------------------------------------- 6. smart button

interface Smart { label: string; icon?: 'go' | 'check' | 'up' | 'film'; run: () => void }

/** Crew: Call sheet → Directions → Check in → Upload footage → Log hours, else Needs you / Grab a job. */
export function smartCrew(d: HomeData, ctx: Ctx, act: Act, now = Date.now(), firstNeed?: NeedRow): Smart {
  const n = d.next;
  const m = n && d.frame?.mine?.shoot_id === n.shoot_id ? d.frame.mine : null;
  if (n && n.is_today) {
    const call = centralAt(n.day, n.call_time ?? n.start_time);
    if (call !== null) {
      const wrap = call + (m?.hours || 2) * 3600e3;
      if (now >= wrap) {
        // Opens the shoot's MEGA folder when it's made (0035), else Deliveries as before.
        const folder = d.folders?.[n.shoot_id];
        // Done uploading (0036) on the shoot page or Jobs counts as uploaded too.
        const uploaded = m?.uploaded || (d.uploads ?? []).includes(n.ticket_id);
        if (!uploaded) return { label: 'Upload footage', icon: 'up', run: () => (folder ? window.open(folder, '_blank', 'noopener') : ctx.go('deliv')) };
        if (!m?.logged) return { label: 'Log hours', icon: 'check', run: () => ctx.go('hours') };
      } else if (!n.checked_in_at && now >= call - 15 * 60e3) {
        return { label: 'Check in', icon: 'check', run: () => void act(async () => { const r = await checkIn(ctx.me.id, n.shoot_id); return r.error ?? (r.queued ? QUEUED : null); }, 'Checked in.') };
      } else if (!n.checked_in_at && now >= call - 2 * 3600e3 && n.place) {
        const place = n.place;
        return { label: 'Directions', icon: 'go', run: () => window.open(mapsUrl(place), '_blank', 'noopener') };
      } else {
        return { label: 'Call sheet', icon: 'film', run: () => openShoot(ctx, n.shoot_id, 'home') };
      }
    } else if (!n.checked_in_at) {
      return { label: 'Call sheet', icon: 'film', run: () => openShoot(ctx, n.shoot_id, 'home') };
    }
  }
  // Nothing booked today (or today's shoot is done and logged): the top Needs you row. A quiet row
  // (an unopened "Brief updated") comes after the next shoot's call sheet.
  const needBtn = (r: NeedRow): Smart => {
    const b = r.actions[0] as HTMLButtonElement;
    return { label: `${b.textContent}: ${r.title}`.slice(0, 44), run: () => b.click() };
  };
  if (firstNeed?.quiet && n && !n.is_today) return { label: 'Call sheet', icon: 'film', run: () => openShoot(ctx, n.shoot_id, 'home') };
  if (firstNeed) return needBtn(firstNeed);
  return { label: 'Grab a job', icon: 'up', run: () => (document.getElementById('sec-jobs') ? scrollTo('sec-jobs') : ctx.go('jobs')) };
}

function smartOwner(d: HomeData, ctx: Ctx): Smart {
  const n = d.needs;
  const approvals = (n?.claims ?? 0) + (n?.hours ?? 0);
  if (approvals) return { label: `Review ${approvals} ${plural(approvals, 'approval')}`, icon: 'check', run: () => (n!.claims ? ctx.go('crewhub', 'approvals') : ctx.go('pay')) };
  if (n?.unstaffed) return { label: 'Assign gap', icon: 'go', run: () => ctx.go('shoots') };
  return { label: 'Open schedule', icon: 'film', run: () => ctx.go('schedule') };
}

function smartPartner(d: HomeData, ctx: Ctx): Smart {
  const c = d.creative;
  if (c?.review) return { label: 'Review next edit', icon: 'film', run: () => ctx.go('edits', 'review') };
  if (c?.requests) return { label: 'Reply to crew', icon: 'go', run: () => ctx.go('creative', 'requests') };
  return { label: 'Open edit queue', icon: 'film', run: () => ctx.go('creative', 'queue') };
}

const ICONS: Record<string, string> = {
  go: 'M3 11l18-8-8 18-2-8z',
  check: 'M5 12l5 5 9-10',
  up: 'M12 16V4M6 10l6-6 6 6M4 20h16',
  film: 'M3 4h18v16H3zM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4',
};
function smartButton(s: Smart): HTMLElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'ico'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path'); p.setAttribute('d', ICONS[s.icon ?? 'go']); svg.append(p);
  return h('div', { class: 'smart' }, h('button', { type: 'button', class: 'btn primary smart-btn', onclick: s.run as EventListener }, svg, s.label));
}

// ---------------------------------------------------------------- the frame

/** The smart button's Needs you row: the top-ranked one, a quiet row counted as just below Log hours (1.9). */
const QUIET_RANK = 1.95;
function firstFor(rows: NeedRow[]): NeedRow | undefined {
  const r = (x: NeedRow) => (x.quiet ? Math.max(x.rank, QUIET_RANK) : x.rank);
  return [...rows].sort((a, b) => r(a) - r(b))[0];
}

/** Glance, hero, shortcuts, Needs you, context block and the smart button, for this role. */
export function frame(d: HomeData, ctx: Ctx, act: Act, offline: boolean): HTMLElement {
  const role = d.role;
  const hero = role === 'owner' ? ownerHero(d, ctx) : role === 'partner' ? partnerHero(d, ctx) : crewHero(d, ctx, act);
  const own = role === 'owner' ? ownerLists(d, ctx) : null;
  const rows = own ? own.rows : role === 'partner' ? partnerNeeds(d, ctx, act) : crewNeeds(d, ctx, act);
  const ob = own?.ob ?? [], bk = own?.bk ?? [];
  const needs = needsBlock(rows, ob, bk);
  const context = role === 'partner' ? editQueue(d, ctx) : weekStrip(d, ctx);
  const smart = role === 'owner' ? smartOwner(d, ctx) : role === 'partner' ? smartPartner(d, ctx) : smartCrew(d, ctx, act, Date.now(), firstFor(rows));
  return h('div', { class: 'frame' }, glance(d, ctx, offline), ...hero, needs, context, smartButton(smart));
}

/** Zuhayr's Needs you total for the Remote summary on Home: the same rows and cards Needs you draws
 *  (main list + onboarding steps + the one "not tickets yet" card). */
/** F68: the same number as the Needs you header (its rows), so Remote's strip and the header
 *  agree. Onboarding and Add to schedule? keep their own counts. */
export function ownerNeedsTotal(d: HomeData, ctx: Ctx): number {
  return ownerLists(d, ctx).rows.length;
}

/** Loading: the same blocks as stripe-shimmer skeletons. */
export function frameSkeleton(d: null, ctx: Ctx): HTMLElement {
  return h('div', { class: 'frame', 'aria-busy': 'true', 'aria-label': 'Loading' }, glance(d, ctx, false),
    h('div', { class: 'skel-block sk-hero' }), h('div', { class: 'skel-block sk-short' }), h('div', { class: 'skel-block sk-head' }),
    h('div', { class: 'skel-block sk-row' }), h('div', { class: 'skel-block sk-row' }), h('div', { class: 'skel-block sk-row' }));
}

