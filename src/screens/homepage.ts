// Home: everyone's own dashboard, the tab the app opens on (src/lib/nav.ts).
//
// One request: home_dashboard() (0030) returns every card's data for the signed-in person.
// First paint comes from the copy saved on this phone (works offline, with an "as of" time),
// then the fresh copy replaces it in place. Realtime changes on the tables Home shows ask for
// it again (debounced). Each card draws on its own: one that throws shows a short note and
// the rest of the page still draws. Skeletons and cards share fixed minimum heights, so the
// page doesn't jump when data arrives.
//
// Cards depend on the role: crew (editors get their edit cards first), partner, owner (the
// Command essentials; the full Command page stays under Admin). For crew, Home replaces the
// Hub tab: offers, jobs, posts, requests and Getting started live here. A card with nothing
// to show is left out, and one quiet line at the bottom says which. Each person can reorder and
// hide cards ("Edit home"); the layout is saved on the phone and in profiles.home_layout.
// No money for crew except their own week; partner only with partner_money (the server
// leaves the numbers out, this file only draws what it gets).
import '../styles/home.css';
import { h } from '../lib/dom';
import { icon } from '../lib/icons';
import { onChanges, grabTicket, listTickets } from '../lib/data';
import { fetchHome, homeBadges, homeIsFresh, layoutFor, savedHome, saveLayout, type HomeData, type Layout } from '../lib/home';
import { checkIn, longDay, partName } from '../lib/shoots';
import { clockIn } from '../lib/pay';
import { QUEUED } from '../lib/outbox';
import { boardGotIt, markRead } from '../lib/notify';
import { openLink } from '../lib/deeplink';
import { saveAnswer } from '../lib/office';
import { openShoot } from '../lib/shootlink';
import { STEP_LABEL } from '../lib/team';
import { pushNudge } from './pushnudge';
import { ago, centralAt, clock, countdown } from '../lib/when';
import { onboardingCard as onboardingChecklist } from './onboarding';
import { openTicketsView } from './tickets';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { needsYou, plural } from './needs';
import { acceptOffer, declineOffer, folded, frame, frameSkeleton, later, ownerNeedsTotal, type Act } from './homeframe';
import { remoteSummary } from './remotesummary';
import { undoable, whenSettled } from '../lib/undo';
import { requestStatus } from '../lib/status';
import { myShootsCard } from './mycrew'; // F68
import { weekGlance } from './glance'; // F68
import { loadFocus, savedFocus, type FocusData } from '../lib/focus'; // F72

// ---------------------------------------------------------------- cards

type Size = 's' | 'm' | 'l';
interface CardDef {
  title: string;
  size: Size; // fixed minimum height (skeleton and card), so nothing jumps
  /** Where the header link goes: [tab, section?]. A function when it depends on the role. */
  to?: [string, string?] | ((d: HomeData) => [string, string?] | undefined);
  /** Draw the body. null = nothing to show, the card is left out (offers, onboarding). */
  body: (d: HomeData, c: Ctx, act: Act) => HTMLElement | null;
}

const CARDS: Record<string, CardDef> = {
  // ---------------------------------------------- crew and partner
  next: { title: 'Next up', size: 'l', to: ['shoots'], body: nextCard },
  offers: { title: 'Offered to you', size: 'm', body: offersCard },
  day: { title: 'Today', size: 's', to: ['schedule'], body: dayCard },
  jobs: { title: 'Jobs for you', size: 'm', to: ['jobs'], body: jobsCard }, // F68: was Schedule
  // F68: the shoots I hold after the next one (the frame shows that), loaded after Home (mycrew.ts).
  mine: { title: 'My shoots', size: 's', to: ['jobs', 'shoot'], body: (d, c) => myShootsCard(d, c) },
  edits: { title: 'My edits', size: 's', to: ['edits'], body: editsCard },
  week: { title: 'This week', size: 'm', to: ['hours', 'week'], body: weekCard },
  requests: { title: 'Requests', size: 's', to: ['me', 'requests'], body: requestsCard },
  onboarding: { title: 'Getting started', size: 's', body: onboardingCard },
  posts: { title: 'From Zuhayr', size: 'm', to: (d) => (d.role === 'crew' ? undefined : ['hub', 'board']), body: postsCard },
  inbox: { title: 'Inbox', size: 'm', to: ['inbox'], body: inboxCard },
  // ---------------------------------------------- editors
  review: { title: 'Review feedback', size: 'm', to: ['edits', 'review'], body: reviewCard },
  deliv: { title: 'Links due', size: 's', to: ['edits'], body: delivCard },
  // ---------------------------------------------- partner
  creative: { title: 'Creative needs you', size: 'm', to: ['creative', 'queue'], body: creativeCard },
  load: { title: 'Team load, 14 days', size: 'm', to: ['schedule'], body: loadCard },
  sched: { title: 'Next 7 days', size: 'm', to: ['schedule'], body: schedCard },
  intake: { title: 'Booking intake', size: 's', to: ['booking'], body: intakeCard },
  // ---------------------------------------------- owner
  needs: { title: 'Everything open', size: 's', to: ['dash'], body: needsCard },
  nums: { title: 'Numbers', size: 'l', to: ['pay'], body: numsCard },
  otoday: { title: 'Today', size: 'm', to: ['schedule'], body: (d, c) => daysCard(d, c, true) },
  onext: { title: 'Next 7 days', size: 'm', to: ['schedule'], body: (d, c) => daysCard(d, c, false) },
  decisions: { title: 'Decisions', size: 'm', to: ['office', 'decisions'], body: decisionsCard },
  crewnow: { title: 'Crew status', size: 's', to: ['crewhub'], body: crewNowCard },
  sync: { title: 'Sync', size: 's', to: ['dash', 'sync'], body: syncCard },
};

// Default order per role. Editors: their edits first.
// Crew: what they need on shift first. Getting started drops to the bottom once it's done.
// F68: no Inbox card (the bell and Me open Inbox); for Zuhayr no "Everything open" (Needs you at the
// top is the same list) and no Numbers (This week above Remote; pay owed is on Team > Money). Crew: My shoots right under the day.
const DEFAULTS: Record<'owner' | 'partner' | 'crew' | 'editor', string[]> = {
  // F70: no Today / Next 7 days for Zuhayr either: the top band already shows both.
  // F72: no Decisions or Booking intake on Zuhayr's Home (asks): Needs you is his focus list only.
  owner: ['crewnow', 'sync'], // F68: Numbers -> This week (glance.ts)
  partner: ['creative', 'next', 'sched', 'load', 'intake', 'day', 'offers', 'week', 'posts'],
  crew: ['next', 'day', 'offers', 'mine', 'jobs', 'edits', 'week', 'posts', 'requests', 'onboarding'],
  editor: ['edits', 'review', 'deliv', 'next', 'day', 'offers', 'mine', 'jobs', 'week', 'posts', 'requests', 'onboarding'],
};
// Old Hub links (?tab=hub&section=board, from notifications) land on these cards.
const SECTION: Record<string, string> = { posts: 'board' };

const roleKey = (d: HomeData) => (d.role === 'crew' && d.editor ? 'editor' : d.role);

/** Cards in the person's order (their saved order first, new cards after), minus hidden. */
function arrange(d: HomeData, l: Layout | null): { order: string[]; hidden: Set<string> } {
  const all = DEFAULTS[roleKey(d)];
  const order = [...(l?.order ?? []).filter((k) => all.includes(k)), ...all.filter((k) => !(l?.order ?? []).includes(k))];
  const ob = d.onboarding;
  if (ob && ob.done >= ob.total && order.includes('onboarding')) order.push(...order.splice(order.indexOf('onboarding'), 1));
  return { order, hidden: new Set((l?.hidden ?? []).filter((k) => all.includes(k))) };
}

// ---------------------------------------------------------------- screen

let unsubscribe: (() => void) | null = null;
let editing = false;

export async function homeScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me } = ctx;
  const root = h('div', { class: 'home' });
  const head = h('div', { class: 'home-head' });
  const cards = h('div', { class: 'home-cards' });
  // F71: crew with no notifications anywhere get one "Turn on notifications" card above the frame
  // (pushnudge.ts): it's how call times reach them, so it sits where they look first. Gone once on.
  const pn = me.role === 'crew' ? h('div', { class: 'pn-host' }) : null;
  root.append(...[pn, head, cards].filter((x): x is HTMLElement => !!x));
  // Zuhayr: the Command sections sit right under the frame (src/screens/command). F49: loaded only
  // once Home's own call is back and the block is on screen, never alongside Home's call.
  // Crew and partner never load that code.
  const owner = me.role === 'owner';
  const cmd = owner ? h('div', { class: 'command-cc cc-wait' }) : null;
  // Zuhayr's Remote, above Command: a small summary from Home's own data (remotesummary.ts).
  // The full remote control loads on Office → Remote and Command only.
  const rc = owner ? h('div', { class: 'rc-host' }) : null;
  // F68: This week at a glance (done, in progress, value, outreach), above Remote. Loads once Home is back.
  const wk = owner ? h('div', { class: 'gw-host' }) : null;
  if (owner) root.classList.add('cc-home'); // wider page on laptops (command.css)

  let data = await savedHome(me.id);
  let offline = false;
  // F72: Zuhayr's focus list + Decided by agents (home_focus(), 0086). undefined = not loaded yet.
  let fd: FocusData | null | undefined = owner ? savedFocus() ?? undefined : undefined;
  const focusCount = (n: number) => {
    window.dispatchEvent(new CustomEvent('crewhub:badges', { detail: { focus: n } }));
    document.querySelector('#rs-needs b')?.replaceChildren(String(n));
  };

  const draw = () => {
    if (!data) { head.replaceChildren(frameSkeleton(null, ctx)); cards.replaceChildren(); return; }
    // The "Now, Next, Needs you" frame on top (homeframe.ts), every other card under it.
    head.replaceChildren(frame(data, ctx, act, offline, fd, focusCount), asOf(data.at, offline));
    myColor(data.color);
    if (editing) { cards.replaceChildren(editor(data, ctx, () => { editing = false; draw(); })); return; }
    const { order, hidden } = arrange(data, layoutFor(me.id, data.layout));
    const skip = folded(data);
    // Command has Decisions with tap-to-decide, so the owner's small Decisions card steps aside.
    const shown = order.filter((k) => !hidden.has(k) && !skip.includes(k) && !(cmd && k === 'decisions'));
    const els = shown.map((k) => card(k, data!, ctx, act));
    const quiet = shown.filter((_, i) => !els[i]).map((k) => CARDS[k].title);
    if (rc) rc.replaceChildren(remoteSummary(data, ctx, ownerNeedsTotal(fd)));
    cards.replaceChildren(...(cmd && rc && wk ? [wk, rc, cmd, h('h2', { class: 'home-more' }, 'Also on Home')] : []), ...els.filter((x): x is HTMLElement => !!x),
      h('div', { class: 'home-foot' },
        quiet.length ? h('p', { class: 'meta muted' }, `${quiet.join(', ')}: nothing right now.`) : null,
        h('div', { class: 'row-line' },
          h('button', { type: 'button', class: 'btn small', onclick: (() => { editing = true; draw(); }) as EventListener }, 'Edit home layout'),
          hidden.size ? h('span', { class: 'meta muted' }, `${hidden.size} hidden by you`) : null)));
    window.dispatchEvent(new CustomEvent('crewhub:badges', { detail: { ...homeBadges(data), ...(owner ? { focus: ownerNeedsTotal(fd) } : {}) } }));
    // Zuhayr's sync dot in the top bar uses Home's sync state (no sync_state / sync_log reads on Home).
    if (data.sync) window.dispatchEvent(new CustomEvent('crewhub:sync', { detail: data.sync.state }));
  };

  // Ask the server again and redraw in place. Used on open, on Realtime changes and after actions.
  const reload = async () => {
    // Zuhayr: his focus list comes in alongside Home's own call (not after it).
    const f = owner ? loadFocus(true).then((x) => { fd = x ?? fd ?? null; }) : null;
    const fresh = await fetchHome(me.id, me.role);
    await f;
    if (fresh) { data = fresh; offline = false; } else offline = true;
    draw();
  };

  // An inline action: do it, get the fresh payload, then redraw with a toast.
  const act: Act = async (fn, ok) => {
    const err = await fn();
    await fetchHome(me.id, me.role);
    ctx.refresh(err ?? ok);
  };

  draw();
  const fresh0 = homeIsFresh(me.id);
  const loaded = fresh0 ? Promise.resolve() : reload();
  // Home itself was fresh enough to skip the call: still get the focus list (cached 20 s in lib/focus.ts).
  if (owner && fresh0) void loadFocus().then((x) => { fd = x ?? fd ?? null; if (root.isConnected && !editing) draw(); });
  if (wk) void loaded.then(() => { if (!wk.firstChild) wk.replaceChildren(weekGlance(ctx)); });
  if (pn) void loaded.then(() => pushNudge(ctx)).then((el) => { if (el) pn.replaceChildren(el); });
  if (cmd) void loaded.then(() => whenNear(cmd, () => {
    cmd.classList.remove('cc-wait');
    void import('./command/index').then((m) => m.mountCommand(ctx, cmd));
  }));

  // Live: changes on what Home shows ask for it again (RLS decides which events arrive).
  unsubscribe?.();
  let t: number | undefined;
  unsubscribe = onChanges(['tickets', 'shoots', 'edits', 'hours', 'board', 'rsvps', 'needs', 'ticket_offers', 'notifications',
    'time_clock', 'deliverables', 'booking_intake', 'name_claims', 'crew_tasks'], () => {
    if (!root.isConnected) { unsubscribe?.(); unsubscribe = null; return; }
    if (editing) return;
    clearTimeout(t); t = window.setTimeout(() => whenSettled(() => { void reload(); }), 600);
  });
  return root;
}

// Run fn once, the first time el is on screen or has been scrolled past (a fast fling can jump
// over it between two frames, which an IntersectionObserver alone would miss). F49: Command on Home.
function whenNear(el: HTMLElement, fn: () => void): void {
  let done = false;
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) fire(); }) : null;
  const check = () => { if (el.isConnected && el.getBoundingClientRect().top < window.innerHeight) fire(); };
  function fire(): void {
    if (done) return;
    done = true;
    io?.disconnect();
    window.removeEventListener('scroll', check);
    if (el.isConnected) fn();
  }
  io?.observe(el);
  window.addEventListener('scroll', check, { passive: true });
  if (!io) check();
}

// The person's own color, as a CSS variable on <html> (set through the CSSOM, which the CSP
// allows; never a style attribute). Used only for the avatar ring and the greeting name.
function myColor(c: string | null | undefined): void {
  const ok = c && /^#[0-9a-f]{3,8}$/i.test(c);
  if (ok) document.documentElement.style.setProperty('--me', c);
  else document.documentElement.style.removeProperty('--me');
}

// How fresh the data is, one quiet line under the frame ("Offline · saved 7:02 AM" offline).
function asOf(at: string | null, offline: boolean): HTMLElement {
  const time = at ? clock(at) : null;
  return h('p', { class: 'home-asof' + (offline ? ' warn' : '') }, !time ? 'Loading' : offline ? `Offline · saved ${time}` : `Updated ${time}`);
}


// One card. A card that throws shows a note; the others still draw.
function card(key: string, d: HomeData, ctx: Ctx, act: Act): HTMLElement | null {
  const def = CARDS[key];
  if (!def) return null;
  let body: HTMLElement | null;
  try { body = def.body(d, ctx, act); } catch { body = h('p', { class: 'empty' }, 'This card didn\'t load. Pull down to try again.'); }
  if (!body) return null; // nothing to show: left out (listed in the quiet line at the bottom)
  const to = typeof def.to === 'function' ? def.to(d) : def.to;
  const open = to ? h('button', { type: 'button', class: 'hcard-open', 'aria-label': `Open ${def.title}`, onclick: (() => ctx.go(to[0], to[1])) as EventListener }, 'See all', icon('chevron', 'chev')) : null;
  const size = body.classList.contains('hquiet') ? 's' : def.size; // a one-line card doesn't keep its full height
  return h('section', { class: `hcard sz-${size}`, id: 'sec-' + (SECTION[key] ?? key), 'data-card': key },
    h('div', { class: 'hcard-head' }, h('h2', {}, def.title), open), body);
}

// ---------------------------------------------------------------- Edit home (move up/down, hide/show; no drag)

function editor(d: HomeData, ctx: Ctx, done: () => void): HTMLElement {
  const me = ctx.me.id;
  const { order, hidden } = arrange(d, layoutFor(me, d.layout));
  const list = h('ol', { class: 'hedit-list' });
  const drawList = () => list.replaceChildren(...order.map((k, i) => h('li', { class: 'hedit-row' + (hidden.has(k) ? ' off' : ''), 'data-card': k },
    h('span', { class: 'hedit-name' }, CARDS[k].title, hidden.has(k) ? h('span', { class: 'meta muted' }, ' · hidden') : null),
    h('span', { class: 'hedit-btns' },
      h('button', { type: 'button', class: 'btn small', 'aria-label': `Move ${CARDS[k].title} up`, disabled: i === 0, onclick: (() => { order.splice(i - 1, 0, order.splice(i, 1)[0]); drawList(); }) as EventListener }, 'Up'),
      h('button', { type: 'button', class: 'btn small', 'aria-label': `Move ${CARDS[k].title} down`, disabled: i === order.length - 1, onclick: (() => { order.splice(i + 1, 0, order.splice(i, 1)[0]); drawList(); }) as EventListener }, 'Down'),
      h('button', { type: 'button', class: 'btn small', 'aria-pressed': hidden.has(k) ? 'true' : 'false', onclick: (() => { if (hidden.has(k)) hidden.delete(k); else hidden.add(k); drawList(); }) as EventListener }, hidden.has(k) ? 'Show' : 'Hide')))));
  drawList();
  const save = async (l: Layout | null, msg: string) => { const err = await saveLayout(me, l); done(); ctx.refresh(err ?? msg); };
  return h('section', { class: 'hcard hedit', id: 'sec-edit' },
    h('div', { class: 'hcard-head' }, h('h2', {}, 'Edit home')),
    h('p', { class: 'meta muted' }, 'Move cards up or down, or hide the ones you don\'t use. Saved on this phone and your profile.'),
    list,
    h('div', { class: 'actions mt10' },
      h('button', { type: 'button', class: 'btn primary', onclick: (() => void save({ order: [...order], hidden: [...hidden] }, 'Home saved.')) as EventListener }, 'Save'),
      h('button', { type: 'button', class: 'btn', onclick: (() => done()) as EventListener }, 'Cancel'),
      h('button', { type: 'button', class: 'btn ghost', onclick: (() => void save(null, 'Home back to the default order.')) as EventListener }, 'Reset')));
}

// ---------------------------------------------------------------- helpers

const empty = (t: string) => h('p', { class: 'empty' }, t);
const list = (...rows: (HTMLElement | null)[]) => h('div', { class: 'hlist' }, ...rows);
const dueLabel = (due: string | null, today: string) => !due ? 'No due date' : due < today ? `Late · ${shortDate(due)}` : due === today ? 'Due today' : `Due ${shortDate(due)}`;
const dayShort = (d: string, today: string) => (d === today ? 'Today' : longDay(d));
function btn(label: string, onclick: (e: Event) => void, cls = 'btn small'): HTMLElement {
  return h('button', { type: 'button', class: cls, onclick: ((e: Event) => { (e.currentTarget as HTMLButtonElement).disabled = true; onclick(e); }) as EventListener }, label);
}
const gauge = (big: string, label: string, frac: number) => {
  const f = Number.isFinite(frac) ? Math.round(Math.min(1, Math.max(0, frac)) * 10) : 0;
  return h('div', { class: 'stat gauge' }, h('i', { class: `ring f${f}`, 'aria-hidden': 'true' }), h('b', { class: big.length > 5 ? 'long' : undefined }, big), h('span', {}, label));
};
// Whole dollars inside a ring ("$413"); the full amount is on Pay / Hours.
const dollars = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const hrs = (n: number) => `${Math.round(n * 100) / 100}h`;

// Keeps a countdown current while it's on screen.
function ticking(target: number | null): HTMLElement {
  const el = h('b', { class: 'hx-big hcount' }, countdown(target, Date.now()));
  const id = window.setInterval(() => { if (!el.isConnected) window.clearInterval(id); else el.textContent = countdown(target, Date.now()); }, 30000);
  return el;
}
// A fold that loads its content the first time it's opened (keeps Home at one request).
function lazyFold(label: string, load: () => Promise<HTMLElement | null>): HTMLElement {
  const body = h('div', { class: 'mt8' });
  const el = h('details', { class: 'fold hfold' }, h('summary', {}, label), body) as HTMLDetailsElement;
  let done = false;
  el.addEventListener('toggle', () => {
    if (!el.open || done) return;
    done = true;
    body.replaceChildren(h('div', { class: 'skel', 'aria-busy': 'true', 'aria-label': 'Loading' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' })));
    void load().then((x) => body.replaceChildren(x ?? empty('Nothing here.')), () => { done = false; body.replaceChildren(empty('Didn\'t load. Close and open to try again.')); });
  });
  return el;
}
const mapLinks = (place: string) => h('div', { class: 'actions' },
  h('a', { class: 'btn small', href: 'https://maps.apple.com/?q=' + encodeURIComponent(place), target: '_blank', rel: 'noopener' }, 'Apple Maps'),
  h('a', { class: 'btn small', href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place), target: '_blank', rel: 'noopener' }, 'Google Maps'));

// ---------------------------------------------------------------- crew cards

function nextCard(d: HomeData, ctx: Ctx, act: Act): HTMLElement | null {
  const n = d.next;
  if (!n) return null;
  // Count down to the call time (else the start), in Central time.
  const target = centralAt(n.day, n.call_time ?? n.start_time) ?? (n.starts_at ? Date.parse(n.starts_at) : null);
  const times = [n.call_time ? `Call ${n.call_time}` : null, n.start_time ? `Start ${n.start_time}${n.end_time ? '–' + n.end_time : ''}` : null].filter(Boolean).join(' · ');
  const onDay: HTMLElement[] = [];
  if (n.is_today) {
    onDay.push(n.checked_in_at
      ? h('span', { class: 'chip on' }, 'Checked in ' + clock(n.checked_in_at))
      : btn('I\'m here', () => void act(async () => { const r = await checkIn(ctx.me.id, n.shoot_id); return r.error ?? (r.queued ? QUEUED : null); }, 'Checked in.'), 'btn'));
    onDay.push(d.clock
      ? h('span', { class: 'chip on' }, 'Clocked in')
      : btn('Clock in', () => void act(async () => { const r = await clockIn(ctx.me.id, n.ticket_id); return r.error ?? (r.queued ? QUEUED : null); }, 'Clocked in.'), 'btn'));
  }
  return h('div', { class: 'hnext' },
    h('div', { class: 'hnext-top' }, ticking(target),
      h('span', { class: 'meta' }, `${n.call_time ? 'to call' : 'to start'} · ${dayShort(n.day, d.today)}`)),
    h('button', { type: 'button', class: 'title-btn', onclick: (() => openShoot(ctx, n.shoot_id, 'home')) as EventListener }, n.title),
    times ? h('p', { class: 'meta' }, times) : null,
    n.place ? h('p', { class: 'hplace' }, n.place) : null,
    n.place ? mapLinks(n.place) : null,
    h('p', { class: 'meta' }, n.crew.length ? 'With ' + n.crew.join(', ') : 'Just you so far'),
    onDay.length ? h('div', { class: 'actions mt8' }, ...onDay) : null);
}

function offersCard(d: HomeData, ctx: Ctx, act: Act): HTMLElement | null {
  if (!d.offers?.length) return null;
  return list(...d.offers.map((o) => h('div', { class: 'hrow' },
    h('div', { class: 'grow' },
      o.shoot_id ? h('button', { type: 'button', class: 'linkbtn hrow-t', onclick: (() => openShoot(ctx, o.shoot_id!, 'home')) as EventListener }, o.title) : h('b', {}, o.title),
      h('div', { class: 'meta' }, [partName(o.part, o.kind), o.day ? dayShort(o.day, d.today) : null, o.start_time, o.place].filter(Boolean).join(' · ')),
      h('div', { class: 'meta' }, `From ${o.offered_by ?? 'Zuhayr'}`)),
    h('div', { class: 'actions' },
      btn('Accept', (e) => acceptOffer(ctx, e.currentTarget as HTMLElement, '.hrow', o)),
      h('button', { type: 'button', class: 'btn small', onclick: (() => void declineOffer(act, o)) as EventListener }, 'Decline')))));
}

function dayCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  // Next up already shows today's first shoot.
  const rows = (d.day ?? []).filter((x) => !(x.type === 'shoot' && x.id === d.next?.shoot_id));
  if (!rows.length) return null;
  return list(...rows.map((x) => h('button', {
    type: 'button', class: 'hrow tap', onclick: (() => (x.type === 'shoot' ? openShoot(ctx, x.id, 'home') : ctx.go('edits'))) as EventListener,
  }, h('span', { class: 'when' }, x.type === 'shoot' ? x.time || 'All day' : 'Edit'),
  h('span', { class: 'grow' }, h('b', {}, x.title), h('span', { class: 'meta block' }, x.type === 'shoot' ? x.place || 'No place set' : `${x.status} · due today`)))));
}

function jobsCard(d: HomeData, ctx: Ctx, _act: Act): HTMLElement | null {
  const j = d.jobs;
  if (!j?.groups) return null;
  // Every open job (what the Hub used to list), loaded only when opened.
  // Only when there are more jobs than the list shows.
  const more = j.groups > new Set(j.list.map((t) => t.group_id)).size;
  const all = more ? lazyFold(`All open jobs (${j.groups})`, async () => { const all = await listTickets(); return openTicketsView(all, (m) => ctx.refresh(m), (id) => openShoot(ctx, id, 'home'), ctx.me.role !== 'crew', all.filter((t) => t.person_id === ctx.me.id)); }) : null;
  if (!j.list.length) return h('div', {}, h('p', { class: 'meta' }, 'None that fit your skills right now.'), all);
  return h('div', {},
    list(...j.list.map((t) => h('div', { class: 'hrow' },
      h('div', { class: 'grow' },
        t.shoot_id ? h('button', { type: 'button', class: 'linkbtn hrow-t', onclick: (() => openShoot(ctx, t.shoot_id!, 'home')) as EventListener }, t.title) : h('b', {}, t.title),
        h('div', { class: 'meta' }, [partName(t.part, t.kind), t.day ? dayShort(t.day, d.today) : t.due ? dueLabel(t.due, d.today) : null, t.start_time, t.place, t.est_hours ? hrs(t.est_hours) : null].filter(Boolean).join(' · ')),
        // Overlaps a shoot they already have (server check, shoot_window()): no Grab.
        t.clash ? h('div', { class: 'meta warn' }, `Clashes with ${t.clash}`) : null),
      t.clash
        ? h('button', { type: 'button', class: 'btn small', disabled: true, 'aria-label': `Grab ${t.title}: clashes with ${t.clash}` }, 'Grab')
        : h('button', { type: 'button', class: 'btn small', onclick: ((e: Event) => { const b = e.currentTarget as HTMLButtonElement; b.disabled = true; later(ctx, b, '.hrow', `It's yours: ${t.title}`, () => grabTicket(t.ticket_id, false)); }) as EventListener }, 'Grab')))),
    all);
}

function editRows(list_: { id: string; title: string; due: string | null; status: string; revisions: number; who?: string }[], today: string, ctx: Ctx, tab = 'edits'): HTMLElement {
  return list(...list_.map((e) => h('button', { type: 'button', class: 'hrow tap', onclick: (() => ctx.go(tab)) as EventListener },
    h('span', { class: 'grow' }, h('b', {}, e.title),
      h('span', { class: 'meta block' }, [e.who, e.status, e.revisions ? `${e.revisions} ${plural(e.revisions, 'revision')}` : null].filter(Boolean).join(' · '))),
    h('span', { class: e.due && e.due < today ? 'chip late' : e.due && e.due <= today ? 'chip on' : 'chip' }, dueLabel(e.due, today)))));
}

function editsCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const e = d.edits;
  if (!e?.list.length) return null;
  return h('div', {},
    e.late ? h('p', { class: 'hx-al mb8' }, h('b', {}, String(e.late)), ` ${plural(e.late, 'edit')} late`) : null,
    editRows(e.list, d.today, ctx),
    e.n > e.list.length ? h('p', { class: 'meta muted mt8' }, `${e.n - e.list.length} more on Edits`) : null);
}

function weekCard(d: HomeData): HTMLElement | null {
  const w = d.week;
  if (!w || (!w.hours && d.role !== 'crew')) return null;
  if (!w.hours) return h('p', { class: 'meta muted hquiet' }, 'No hours this week.');
  const all = w.hours || 1;
  return h('div', { class: 'stats hstats' },
    gauge(hrs(w.hours), 'logged this week', w.hours / 40),
    gauge(hrs(w.pending), 'waiting for approval', w.pending / all),
    // $ only when the server sends it: crew (their own), owner, partner with partner_money.
    d.pay && w.est_pay !== null ? gauge(dollars(w.est_pay), 'est. pay this week', w.approved / all) : gauge(hrs(w.approved), 'approved', w.approved / all));
}

function requestsCard(d: HomeData): HTMLElement | null {
  const r = d.requests;
  if (!r?.list.length) return null;
  return list(...r.list.map((n) => h('div', { class: 'hrow' },
    h('div', { class: 'grow' }, h('b', {}, n.kind), h('div', { class: 'meta' }, n.body),
      n.reply ? h('div', { class: 'hreply' }, 'Reply: ' + n.reply) : null),
    h('span', { class: n.status === 'open' ? 'chip st-open' : 'chip' }, requestStatus(n.status)))));
}

function onboardingCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const o = d.onboarding;
  if (!o) return null;
  const pct = Math.round((o.done / o.total) * 100);
  const done = o.done >= o.total;
  return h('div', {},
    h('div', { class: 'ob-meter' }, h('meter', { min: '0', max: '100', value: String(pct), 'aria-label': 'Getting started' }), h('span', { class: 'ob-pct' }, `${pct}%`)),
    h('p', { class: 'meta' }, done ? 'All done.' : `${o.done} of ${o.total} done. Next: ${STEP_LABEL[o.next as keyof typeof STEP_LABEL] ?? o.next}`),
    // The full checklist (what the Hub showed), loaded when opened.
    done ? null : lazyFold('Show the steps', () => onboardingChecklist(ctx)));
}

function postsCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const p = d.posts;
  if (!p?.list.length) return null;
  return list(...p.list.map((x) => h('div', { class: 'hrow' + (!x.seen && !x.mine ? ' new' : '') },
    h('div', { class: 'grow' }, x.pinned ? h('span', { class: 'pin' }, 'Pinned ') : null, h('span', { class: 'hpost' }, x.body),
      h('div', { class: 'meta' }, `${x.by} · ${shortDate(x.at)}`)),
    x.mine ? null : x.got_it ? h('span', { class: 'chip on' }, 'Got it')
      : btn('Got it', (e) => gotIt(ctx, e.currentTarget as HTMLElement, x.id)))));
}

// Got it on a post: the button becomes the "Got it" chip at once, with Undo (src/lib/undo.ts).
function gotIt(ctx: Ctx, b: HTMLElement, post: string): void {
  const chip = h('span', { class: 'chip on' }, 'Got it');
  undoable('Got it.', {
    apply: () => b.replaceWith(chip),
    revert: () => { chip.replaceWith(b); (b as HTMLButtonElement).disabled = false; },
    commit: () => boardGotIt(post),
    after: (err) => { if (!err) void fetchHome(ctx.me.id, ctx.me.role); },
  });
}

function inboxCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const i = d.inbox;
  if (!i.latest.length) return null;
  return h('div', {},
    i.unread ? h('p', { class: 'hx-al mb8' }, h('b', {}, String(i.unread)), ' unread') : null,
    list(...i.latest.map((n) => h('button', {
      type: 'button', class: 'hrow tap' + (n.read ? '' : ' new'),
      onclick: (() => { if (!n.read) void markRead([n.id]); if (!openLink(ctx, n.link, 'home')) ctx.go('inbox'); }) as EventListener,
    }, h('span', { class: 'grow' }, h('b', {}, n.title)), h('span', { class: 'meta' }, shortDate(n.at))))));
}

// ---------------------------------------------------------------- editor cards

function reviewCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  if (!d.review?.length) return null;
  return list(...d.review.map((e) => h('button', { type: 'button', class: 'hrow tap', onclick: (() => ctx.go('edits', 'review')) as EventListener },
    h('span', { class: 'grow' }, h('b', {}, e.title),
      h('span', { class: 'meta block' }, e.changes ? 'Changes asked' : e.status === 'In review' ? 'Waiting on review' : `${e.revisions} ${plural(e.revisions, 'revision')}`),
      e.note ? h('span', { class: 'hreply block' }, e.note) : null),
    h('span', { class: e.changes ? 'chip late' : 'chip' }, dueLabel(e.due, d.today)))));
}

function delivCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  if (!d.deliv?.length) return null;
  return list(...d.deliv.map((x) => h('button', { type: 'button', class: 'hrow tap', onclick: (() => ctx.go(x.type === 'edit' ? 'edits' : 'deliv')) as EventListener },
    h('span', { class: 'grow' }, h('b', {}, x.title), h('span', { class: 'meta block' }, [x.what, x.step, x.type === 'edit' ? 'Review link not sent' : null].filter(Boolean).join(' · '))),
    h('span', { class: x.due && x.due < d.today ? 'chip late' : 'chip' }, dueLabel(x.due, d.today)))));
}

// ---------------------------------------------------------------- partner cards

function creativeCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const c = d.creative!;
  if (!c.due && !c.late && !c.review && !c.revisions && !c.requests && !c.list.length) return null;
  const strip = needsYou([
    { n: c.late, text: `${plural(c.late, 'edit')} late`, go: () => ctx.go('creative', 'queue') },
    { n: c.due, text: `${plural(c.due, 'edit')} due in 7 days`, go: () => ctx.go('creative', 'queue') },
    { n: c.review, text: 'in review', go: () => ctx.go('edits', 'review') },
    { n: c.revisions, text: `with ${plural(c.revisions, 'revision')}`, go: () => ctx.go('creative', 'queue') },
    { n: c.requests, text: `creative ${plural(c.requests, 'request')}`, go: () => ctx.go('creative', 'requests') },
  ]);
  strip.querySelector('h2')?.remove(); // the card has its own title
  return h('div', {}, strip, c.list.length ? editRows(c.list, d.today, ctx, 'creative') : null);
}

function loadCard(d: HomeData): HTMLElement | null {
  const l = d.load ?? [];
  if (!l.length) return null;
  const max = Math.max(8, ...l.map((x) => x.booked + x.quoted));
  return list(...l.slice(0, 6).map((x) => h('div', { class: 'hload' },
    h('span', { class: 'hload-n' }, x.name),
    h('meter', { min: '0', max: String(max), value: String(x.booked), 'aria-label': `${x.name}: ${x.booked} hours booked` }),
    h('span', { class: 'meta' }, `${hrs(x.booked)}${x.quoted ? ` + ${hrs(x.quoted)} quoted` : ''}`))));
}

function schedCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const s = d.sched ?? [];
  if (!s.length) return null;
  return list(...s.map((x) => h('button', { type: 'button', class: 'hline tap', onclick: (() => openShoot(ctx, x.shoot_id, 'home')) as EventListener },
    h('span', { class: 'when' }, dayShort(x.day, d.today).replace(/,.*$/, '') + (x.start_time ? ' ' + x.start_time : '')),
    h('span', { class: 'what' }, x.title),
    h('span', { class: x.status === 'tentative' ? 'chip' : x.open ? 'chip late' : 'chip on' },
      x.status === 'tentative' ? 'Quoted' : x.open ? `${x.open} open` : x.crew.join(', ') || 'Crewed'))));
}

function intakeCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const i = d.intake;
  if (!i?.n) return null;
  return h('div', {},
    h('p', { class: 'hx-al mb8' }, h('b', {}, String(i.n)), ` new ${plural(i.n, 'request')}`),
    list(...i.list.map((x) => h('button', { type: 'button', class: 'hrow tap', onclick: (() => ctx.go('booking')) as EventListener },
      h('span', { class: 'grow' }, h('b', {}, x.who ?? 'New request'), h('span', { class: 'meta block' }, [x.service, x.day ? longDay(x.day) : null].filter(Boolean).join(' · ')))))));
}

// ---------------------------------------------------------------- owner cards

function needsCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  const n = d.needs!;
  if (!Object.values(n).some((x) => x > 0)) return null;
  const strip = needsYou([
    { n: n.decisions, text: `${plural(n.decisions, 'decision')} waiting`, go: () => ctx.go('office', 'decisions') },
    { n: n.claims, text: `${plural(n.claims, 'name claim')} to approve`, go: () => ctx.go('crewhub', 'approvals') },
    { n: n.requests, text: `crew ${plural(n.requests, 'request')} open`, go: () => ctx.go('crewhub', 'requests') },
    { n: n.hours, text: `hours ${plural(n.hours, 'entry', 'entries')} to approve (${hrs(n.hours_h)})`, go: () => ctx.go('pay') },
    { n: n.payroll, text: `pay ${plural(n.payroll, 'period')} ready to close`, go: () => ctx.go('payroll', 'periods') },
    { n: n.unstaffed, text: `${plural(n.unstaffed, 'shoot')} in 3 days with no crew`, go: () => ctx.go('shoots') },
    { n: n.late_edits, text: `${plural(n.late_edits, 'edit')} past due`, go: () => ctx.go('creative', 'queue') },
    { n: n.past, text: `past or undated ${plural(n.past, 'job')} still open`, go: () => ctx.go('dash', 'past') },
  ]);
  strip.querySelector('h2')?.remove();
  return strip;
}

function numsCard(d: HomeData): HTMLElement {
  const n = d.nums!;
  const allH = n.approved_h + n.pending_h;
  return h('div', { class: 'stats hstats4' },
    gauge(dollars(n.owed), 'pay owed', n.approved_h / allH),
    gauge(hrs(n.pending_h), 'hours waiting', n.pending_h / allH),
    gauge(String(n.open), plural(n.open, 'open job'), n.open / n.live),
    gauge(String(n.edits_due), 'edits due in 7 days', n.edits_due / n.edits_all));
}

function daysCard(d: HomeData, ctx: Ctx, today: boolean): HTMLElement | null {
  const rows = (d.days ?? []).filter((x) => (x.day === d.today) === today);
  if (!rows.length) return null;
  return list(...rows.map((x) => {
    const tag = x.status === 'tentative' ? 'Quoted' : x.crew.length ? x.crew.join(', ') : 'Needs crew';
    // Zuhayr: Assign ▾ beside the line (0052); the line itself still opens the shoot.
    // Loaded after paint so Home's first download stays small (crew never load it).
    const am = ctx.me.role === 'owner' ? h('span', { class: 'am-slot' }) : null;
    if (am) void import('./assignmenu').then((m) => { const c = m.assignControl(ctx, { shoot: x.id, title: x.title, holder: x.crew.length ? x.crew.join(', ') : null }); if (c) am.replaceWith(c); });
    const line = h('button', { type: 'button', class: 'hline tap', onclick: (() => openShoot(ctx, x.id, 'home')) as EventListener },
      h('span', { class: 'when' }, today ? x.start_time || 'All day' : dayShort(x.day, d.today).replace(/,.*$/, '')),
      h('span', { class: 'what' }, x.title, today && (x.place || x.client) ? h('span', { class: 'meta block' }, [x.place, x.client].filter(Boolean).join(' · ')) : null),
      h('span', { class: tag === 'Needs crew' ? 'chip late' : tag === 'Quoted' ? 'chip' : 'chip on' }, tag));
    return am ? h('div', { class: 'am-row' }, line, am) : line;
  }));
}

function decisionsCard(d: HomeData, _ctx: Ctx, act: Act): HTMLElement | null {
  const list_ = d.decisions ?? [];
  if (!list_.length) return null;
  return list(...list_.map((x) => h('div', { class: 'odec' },
    h('div', { class: 'odec-head' }, h('b', {}, x.text), x.dollars ? h('span', { class: 'chip' }, '$' + Number(x.dollars).toLocaleString('en-US')) : null),
    x.options.length ? h('div', { class: 'oopts' }, ...x.options.slice(0, 4).map((o) =>
      btn(o.label, () => void act(() => saveAnswer(x.key, x.text, o.label), `Answered: ${o.label}.`), 'btn small'))) : h('p', { class: 'meta muted' }, 'Answer in Office.'))));
}

function crewNowCard(d: HomeData): HTMLElement | null {
  const c = d.crewnow!;
  const t = (iso: string) => clock(iso);
  if (!c.checked_in.length && !c.clocked_in.length) return c.on_today ? empty(`${c.on_today} on shoots today, nobody checked in yet.`) : null;
  return list(
    ...c.clocked_in.map((x) => h('div', { class: 'hrow' }, h('span', { class: 'hx-dot', 'aria-hidden': 'true' }), h('span', { class: 'grow' }, h('b', {}, x.name), ' clocked in'), h('span', { class: 'meta' }, 'since ' + t(x.since)))),
    ...c.checked_in.map((x) => h('div', { class: 'hrow' }, h('span', { class: 'grow' }, h('b', {}, x.name), h('span', { class: 'meta block' }, x.shoot)), h('span', { class: 'meta' }, 'here ' + t(x.at)))));
}

function syncCard(d: HomeData): HTMLElement | null {
  const s = d.sync!;
  const old = (iso: string | null) => !iso || Date.now() - new Date(iso).getTime() > 24 * 3600e3;
  if (!s.state.length) return null;
  return h('div', { class: 'hsync' }, ...s.state.map((x) => h('span', { class: x.error ? 'chip late' : old(x.last) ? 'chip st-open' : 'chip on', title: x.error ?? undefined },
    `${x.source} · ${x.error ? 'error' : x.last ? ago(x.last) : 'never'}`)),
  s.errors_24h ? h('p', { class: 'meta warn' }, `${s.errors_24h} ${plural(s.errors_24h, 'error')} in 24h`) : null);
}
