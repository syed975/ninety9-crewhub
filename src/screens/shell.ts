// Signed-in app frame. Phone: top bar + bottom tab bar (4 tabs, no More; the rest is on Me). Laptop
// (>=900px): left sidebar with every tab. Tabs come from the modules registry
// (src/modules/index.ts + the `modules` table, 0010; bar slots in config.primary, 0019).
//
// Opening the app lands on the role's home tab (src/lib/nav.ts). The first paint uses what
// this phone already has (saved module list, last snapshot of the screen), then fresh data
// replaces it. Redraws the open tab live when tickets, edits, hours or the board change
// (Supabase Realtime). Owner/partner can open anyone's team page; it replaces the tab until "Back".
import { h, brandMark } from '../lib/dom';
import { icon } from '../lib/icons';
import type { Person } from '../lib/auth';
import { frameProfile, onChanges, settings, setupDone, type Profile } from '../lib/data';
import { frameModules, openNeedCount, syncStatus, type ModuleRow } from '../lib/hub';
import { forgetFrame } from '../lib/frame';
import { MODULES, navFor, preloadAll, tabsFor, type Ctx, type Nav, type NavRole, type Tab } from '../modules';
import { setToastHost, undoPending, whenSettled } from '../lib/undo';
import { expireHome } from '../lib/home';
// F69: the team page and the setup steps load on demand (most opens show neither).
const personScreen = async (ctx: Ctx, id: string) => (await import('./person')).personScreen(ctx, id);
const setupScreen = async (me: Person, done: () => void) => (await import('./setup')).setupScreen(me, done);
import { installGuideSeen, installScreen } from './install';
import { loadSnap, peek, resetSavedFlag, saveSnap, showingSavedSince } from '../lib/offline';
import { pendingClaimCount } from '../lib/claims';
import { askSeg, homeTab, resolveTab, saveTab, savedTab, takeDeepLink, takeNoteId } from '../lib/nav';
import { markRead, navBadges, unreadCount } from '../lib/notify';
import { clearShootLink, shootParam } from '../lib/shootlink';
import { searchButton } from './search';
import { startOutbox } from '../lib/outbox';
import { clock } from '../lib/when';
import { setupNeed } from '../lib/syncsetup';
import { onSlow } from '../lib/net';
import '../styles/net.css';
import { applyTarget, askItem, hashPath, resolveHash, revealItem, takeHash } from '../lib/deeplink';
import { healthRed } from '../lib/health'; // F65
import { couldntLoad, isStaleChunk, updateReady } from '../lib/update'; // F69
import { addHint } from '../lib/hints'; // F68

// Only one live subscription at a time, even if sign-in events redraw the app.
let unsubscribe: (() => void) | null = null;
let unsubscribeBadges: (() => void) | null = null;
let unsubscribeInbox: (() => void) | null = null;
let unsubscribeSlow: (() => void) | null = null;
let shellGen = 0; // a newer shell() call makes older ones stop

const EDITOR_ROLES = ['Editing', 'Graphic design'];
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Screen snapshots (offline.ts) without style attributes (F24). Crew colors are set through
// CSSOM (el.style.setProperty, allowed by the CSP), but outerHTML writes them out as style=""
// and putting that back with innerHTML is an inline style the CSP blocks ("Applying inline
// style violates style-src 'self'"). Saved copies drop them; old saved copies are parsed by
// DOMParser (a separate document with no CSP) and cleaned before they go on the page.
function snapHtml(el: HTMLElement): string {
  const c = el.cloneNode(true) as HTMLElement;
  c.removeAttribute('style');
  c.querySelectorAll('[style]').forEach((x) => x.removeAttribute('style'));
  return c.outerHTML;
}
function snapNodes(html: string): DocumentFragment {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  body.querySelectorAll('[style], script').forEach((x) => (x.tagName === 'SCRIPT' ? x.remove() : x.removeAttribute('style')));
  const f = document.createDocumentFragment();
  f.append(...Array.from(body.childNodes).map((n) => document.importNode(n, true)));
  return f;
}

export async function shell(me: Person, mount: HTMLElement): Promise<void> {
  const gen = ++shellGen;
  const stale = () => gen !== shellGen;
  unsubscribe?.(); unsubscribe = null;
  unsubscribeBadges?.(); unsubscribeBadges = null;

  // Crew and partner finish setup first (owner skips it). A saved "done" opens the app at
  // once; the real answer is checked right after and sends them to setup if it changed.
  if (me.role !== 'owner') {
    if ((await peek<boolean>(`setup:${me.id}`)) === true) {
      void setupDone(me.id).then((ok) => { if (!ok && !stale()) void shell(me, mount); });
    } else if (!(await setupDone(me.id))) {
      if (!stale()) mount.replaceChildren(await setupScreen(me, () => { void shell(me, mount); }));
      return;
    }
  }
  // First time on this device: show how to add CrewHub to the Home Screen + turn on notifications.
  if (!installGuideSeen()) {
    mount.replaceChildren(installScreen(me, () => { void shell(me, mount); }));
    return;
  }

  let viewing: string | null = null; // person id of an open team page
  const noteId = takeNoteId(); // opened from a push: mark that notification read (0021)
  if (noteId) void markRead([noteId]);
  const link = takeDeepLink();
  const hashLink = link ? null : takeHash(); // #/salesdesk, #/command/brainmap ... (F24, lib/deeplink.ts)
  // Old keys (?tab=shoots) open the tab they moved into (0032).
  let current = resolveTab(link?.tab ?? savedTab(me.id) ?? '');
  // Exact links (0051): the item to scroll to, and the segment (Jobs > To edit) it sits in.
  if (link?.item) askItem(current, link.item);
  if (link?.section) askSeg(current, link.section);

  // "Edit my info" on Me reopens the setup steps, then comes back to the app.
  const editSetup = async () => {
    unsubscribe?.(); unsubscribe = null;
    mount.replaceChildren(await setupScreen(me, () => { void shell(me, mount); }));
  };
  // A link (notification, push) can name a tab this person doesn't have: go home instead.
  const has = (key: string) => tabs.some((t) => t.key === key);
  const ctx: Ctx = {
    me,
    partnerMoney: false,
    refresh: (m) => { void draw(m); },
    // Tapping the open tab goes to its top; Back from a shoot page (?shoot= still set) keeps the scroll.
    go: (key, section) => { if (key === current && !viewing && !section && !shootParam()) scrollMemo.delete(current); clearShootLink(); viewing = null; key = resolveTab(key); current = has(key) ? key : homeTab(navRole, tabs.map((t) => t.key)); if (section) askSeg(current, section); saveTab(me.id, current); void draw(undefined, section); },
    back: () => { viewing = null; void draw(); },
    openPerson: (id) => { viewing = id; void draw(); },
    editSetup: () => { void editSetup(); },
    openInstall: () => { mount.replaceChildren(installScreen(me, () => { void shell(me, mount); })); },
    nav: () => nav,
  };

  // ------------------------------------------------------------ tabs for this person
  let tabs: Tab[] = [];
  let nav: Nav = { bar: [], more: [] };
  let navRole: NavRole = me.role;
  const applyBase = (profile: Profile | null, rows: ModuleRow[] | null, s: { partner_money: boolean } | null) => {
    ctx.partnerMoney = !!s?.partner_money;
    let t = tabsFor(rows, ctx);
    // Editors (editing/design only) get the editor bar and no Availability, like v1.
    const roles = profile?.roles ?? [];
    const editor = me.role === 'crew' && roles.length > 0 && roles.every((r) => EDITOR_ROLES.includes(r));
    navRole = editor ? 'editor' : me.role;
    if (editor) t = t.filter((x) => x.key !== 'avail');
    if (!t.length) t = [{ key: 'me', label: 'Me', def: MODULES.me, group: 'You', primary: {} }]; // never leave someone with no tabs
    tabs = t;
    nav = navFor(t, navRole);
    if (!tabs.some((x) => x.key === current)) current = homeTab(navRole, tabs.map((x) => x.key));
  };
  const navSig = () => tabs.map((t) => t.key + t.label).join() + navRole;

  // Saved copies first (instant), fresh ones right after.
  const fresh = Promise.all([frameProfile(me.id), me.role === 'partner' ? settings() : Promise.resolve(null), frameModules()]); // once per app load (frame.ts)
  const [savedProfile, savedRows] = await Promise.all([peek<Profile>(`profile:${me.id}`), peek<ModuleRow[]>('modules')]);
  if (savedRows) applyBase(savedProfile, savedRows, null);
  else { const [p, s, r] = await fresh; applyBase(p, r, s); }
  if (stale()) return;
  // Tab names this person can be sent to by a hash link: key, label shown, registry labels.
  const hashTabs = () => tabs.map((t) => ({ key: t.key, label: t.label, also: [t.def.label, ...Object.values(t.def.labels ?? {})] }));
  let hashSection: string | undefined;
  if (hashLink) {
    const t = resolveHash(hashLink, hashTabs(), me.role === 'owner');
    if (t && has(t.tab)) { current = applyTarget(t); hashSection = t.section; }
  }
  saveTab(me.id, current);

  // ------------------------------------------------------------ frame
  const title = h('h1', { class: 'title' });
  const syncDot = h('span', { class: 'sync', role: 'img', 'aria-label': 'Checking' });
  const initial = (me.name.trim()[0] || '?').toUpperCase();
  // Bell: unread notifications, opens Inbox (0021). Hidden if Zuhayr switches Inbox off.
  // F72: Zuhayr's bell counts his focus list (Needs you, max 5) and opens it on Home; Inbox is on Me.
  const focusBell = me.role === 'owner';
  const toNeeds = () => {
    if (current === 'home' && !viewing) { document.getElementById('sec-needsyou')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    ctx.go('home');
    let n = 0;
    const t = setInterval(() => { const el = document.getElementById('sec-needsyou'); if (el || ++n > 40) { clearInterval(t); el?.scrollIntoView({ block: 'start' }); } }, 50);
  };
  const bell = h('button', { type: 'button', class: 'bell', 'aria-label': focusBell ? 'Needs you' : 'Inbox', onclick: (() => (focusBell ? toNeeds() : ctx.go('inbox'))) as EventListener }, icon('bell'));
  const drawBell = () => {
    const n = (focusBell ? badges.focus : badges.inbox) ?? 0;
    bell.hidden = !focusBell && !tabs.some((t) => t.key === 'inbox');
    bell.setAttribute('aria-label', focusBell ? (n ? `Needs you, ${n}` : 'Needs you') : n ? `Inbox, ${n} unread` : 'Inbox');
    bell.replaceChildren(icon('bell'), ...(n ? [badge(n)!] : []));
  };
  const syncText = h('span', { class: 'sync-t', 'aria-hidden': 'true' });
  const top = h('header', { class: 'topbar' },
    h('div', { class: 'tb-l' }, title),
    h('div', { class: 'top-right' },
      syncText,
      me.role === 'owner' ? h('button', { type: 'button', class: 'sync-btn', 'aria-label': 'Sync status', onclick: (() => ctx.go('dash', 'sync')) as EventListener }, syncDot) : syncDot,
      searchButton(ctx), // global search (0027), also Cmd/Ctrl+K
      bell,
      h('button', { type: 'button', class: 'avatar', 'aria-label': 'Me', onclick: (() => ctx.go('me')) as EventListener }, initial)));
  const side = h('nav', { class: 'side', 'aria-label': 'Sections' });
  const bar = h('nav', { class: 'tabbar', 'aria-label': 'Sections' });
  const ptr = h('div', { class: 'ptr', 'aria-hidden': 'true' });
  const offline = h('p', { class: 'offline', role: 'status', hidden: true });
  // A request waiting over 8 s (net.ts): say so, with Retry. The screen keeps its skeleton or
  // saved copy underneath; nothing is blanked. Retry draws the open screen again.
  const slowBar = h('div', { class: 'offline slow', role: 'status', hidden: true },
    h('span', {}, 'Still loading… (slow connection)'),
    h('button', { type: 'button', class: 'btn small', onclick: (() => { slowBar.hidden = true; syncChecked = 0; forgetFrame(); expireHome(); void draw(); }) as EventListener }, 'Retry'));
  const pane = h('div', { class: 'pane', id: 'main' });
  const toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
  const mainCol = h('div', { class: 'main' }, top, offline, slowBar, ptr, pane);
  mount.replaceChildren(h('div', { class: 'app' }, side, mainCol, bar, toastEl));


  // ------------------------------------------------------------ nav + badges
  const badges: Record<string, number> = {};
  const isOn = (t: Tab) => !viewing && t.key === current;
  const badge = (n: number) => (n > 0 ? h('span', { class: 'badge', 'aria-label': `${n} waiting` }, n > 99 ? '99+' : String(n)) : null);
  const item = (t: Tab) => h('button', {
    type: 'button', class: 'nav-item', 'aria-current': isOn(t) ? 'page' : false,
    onclick: (() => ctx.go(t.key)) as EventListener,
  }, icon(t.key), h('span', { class: 'lbl' }, t.label), badge(badges[t.key] ?? 0));

  function drawNav(): void {
    drawBell();
    // 4 tabs, no More (0032): everything else is on Me (Everything else) and the laptop sidebar.
    bar.replaceChildren(...nav.bar.map(item));

    const group = (name: string, list: Tab[]) => h('div', { class: 'nav-group' }, h('h2', {}, name), ...list.map(item));
    side.replaceChildren(
      h('div', { class: 'brand side-brand' }, brandMark(), h('span', {}, 'Slate')),
      h('div', { class: 'nav-group' }, ...nav.bar.map(item)),
      ...nav.more.map((g) => group(g.group, g.tabs)));
  }

  // Owner: name claims + open requests on Crew hub.
  let counting: number | undefined;
  const countBadges = () => {
    clearTimeout(counting);
    if (current === 'home' && !viewing) return; // Home sends its counts (crewhub:badges below): no extra requests
    counting = window.setTimeout(async () => {
      // One call (nav_badges, 0063); the three counts as before on a server without it.
      const b = await navBadges();
      if (b) Object.assign(badges, b);
      else {
        if (me.role === 'owner') {
          const [c, n] = await Promise.all([pendingClaimCount(), openNeedCount()]);
          badges.crewhub = c + n;
        } // crew: no Hub tab since 0030 (its counts are on Home)
        badges.inbox = await unreadCount();
      }
      if (!stale()) drawNav();
    }, 300);
  };

  // Sync dot: green = up to date, amber = saved data or a sync is behind, red = offline or a sync error.
  let syncChecked = 0;
  let syncState: [string, string] = ['ok', 'Synced'];
  // On Home the state comes with Home's payload (crewhub:sync below), so the dot asks for nothing.
  let homeSync: { source: string; last_synced: string | null; last_error: string | null }[] | null = null;
  async function drawSync(): Promise<void> {
    const onHome = current === 'home' && !viewing;
    if (me.role === 'owner' && (homeSync || (navigator.onLine && !onHome && Date.now() - syncChecked > 60_000))) {
      syncChecked = Date.now();
      const state = homeSync ?? (await syncStatus()).state;
      homeSync = null;
      // Setup waiting on Zuhayr (a secret not set, Leads not shared) isn't a failure: it's a
      // "Needs setup" row on Home, not a red dot (F24, lib/syncsetup.ts).
      const real = state.filter((x) => !setupNeed(x.source, x.last_error));
      const err = real.find((x) => x.last_error);
      const old = real.find((x) => !x.last_synced || Date.now() - new Date(x.last_synced).getTime() > 24 * 3600e3);
      syncState = err ? ['bad', `${err.source} sync error`] : old ? ['warn', `${old.source} sync is behind`] : ['ok', 'Synced'];
      const sick = await healthRed(); // F65: a red health check (Remote → Health) turns the dot red too
      if (sick && syncState[0] !== 'bad') syncState = ['bad', sick];
    }
    const [cls, text] = !navigator.onLine ? ['bad', 'Offline · saved'] : showingSavedSince !== null ? ['warn', 'Offline · saved'] : syncState;
    syncDot.setAttribute('class', 'sync ' + cls);
    syncDot.setAttribute('aria-label', text);
    syncDot.setAttribute('title', text);
    syncText.textContent = text;
  }

  // ------------------------------------------------------------ toast
  // One line, plus an Undo button for reversible actions (src/lib/undo.ts). A plain message
  // doesn't replace one that still has its Undo showing.
  let toastT: number | undefined;
  const toast = (m: string, undo?: () => void, ms = 3200) => {
    if (!undo && undoPending() && toastEl.querySelector('.toast-undo')) return;
    const text = h('span', { class: 'toast-t' }, m);
    const btn = undo ? h('button', { type: 'button', class: 'toast-undo', onclick: (() => { clearTimeout(toastT); toastEl.classList.remove('show'); undo(); }) as EventListener }, 'Undo') : null;
    toastEl.replaceChildren(text, ...(btn ? [btn] : []));
    toastEl.classList.toggle('has-undo', !!undo);
    toastEl.classList.add('show');
    clearTimeout(toastT);
    toastT = window.setTimeout(() => toastEl.classList.remove('show'), ms);
  };
  setToastHost(toast);

  // ------------------------------------------------------------ draw the open screen
  let drawing = 0;
  let shownKey = '';
  // Scroll position per screen ("schedule", "person:<id>" ...) while the app is open.
  const scrollMemo = new Map<string, number>();
  const skeleton = () => h('div', { class: 'skel', 'aria-busy': 'true', 'aria-label': 'Loading' },
    ...[1, 2, 3, 4, 5].map(() => h('div', { class: 'skel-row' })));

  async function draw(msg?: string, section?: string): Promise<void> {
    const n = ++drawing;
    const tab = tabs.find((t) => t.key === current)!;
    // A shoot page (?shoot=) is its own screen for scroll memory, so Back lands where the list was.
    const shoot = shootParam();
    const key = viewing ? 'person:' + viewing : current + (shoot ? ':shoot:' + shoot : '');
    title.textContent = viewing ? 'Team page' : tab.label;
    document.title = `${title.textContent} · Slate`;
    drawNav();
    countBadges();
    if (msg) toast(msg);
    const prevY = window.scrollY;
    if (key !== shownKey) {
      // Leaving a screen: remember where it was scrolled, so Back (or its tab) returns there.
      if (shownKey) scrollMemo.set(shownKey, prevY);
      // New screen: show its last snapshot (read only) or skeleton rows while it loads.
      window.scrollTo(0, 0);
      const snap = viewing || shoot ? null : await loadSnap(`${me.id}:${current}`);
      if (n !== drawing) return;
      if (snap) { const s = h('div', { class: 'snap', inert: true }); s.append(snapNodes(snap)); pane.replaceChildren(s); }
      else pane.replaceChildren(skeleton());
    }
    top.classList.add('loading');
    resetSavedFlag();
    let el: HTMLElement;
    try {
      el = viewing ? await personScreen(ctx, viewing) : await tab.def.load({ ...ctx, row: tab.row });
    } catch (e) {
      // F69: a screen that throws (or whose code can't be fetched) gets Retry, never a blank pane.
      // A missing chunk after a release means this tab is on an old build: offer the reload.
      if (isStaleChunk(e)) updateReady();
      console.warn(`Screen ${viewing ? 'person' : current} failed:`, e); // warn: suites fail on the Couldn't load state itself
      el = couldntLoad(() => { void draw(); });
    }
    if (n !== drawing) return; // ignore stale draws
    top.classList.remove('loading');
    const same = key === shownKey;
    pane.replaceChildren(el);
    // Same screen redrawn (live update, pull to refresh, after an action): stay where you were.
    // Back on a screen you left: return to where you were on it. Tapping the open tab: top.
    const y = same ? prevY : scrollMemo.get(key) ?? 0;
    if (y) window.scrollTo(0, Math.min(y, document.documentElement.scrollHeight));
    shownKey = key;
    if (!viewing && !shoot) void saveSnap(`${me.id}:${current}`, snapHtml(el));
    if (!viewing && !shoot) addHint(el, current, navRole, me.id); // F68: after the snapshot, so saved copies don't carry it
    // No signal: the screen is showing the last saved copy. Say so, with the time.
    offline.hidden = showingSavedSince === null;
    if (showingSavedSince !== null) {
      offline.textContent = 'Offline · saved ' + clock(showingSavedSince);
    }
    void drawSync();
    if (section) reveal(section);
    if (!viewing) revealItem(current, pane);
  }

  // Scroll to a section (id "sec-<name>") and open it if it's folded.
  function reveal(section: string): void {
    const el = pane.querySelector<HTMLElement>('#sec-' + section);
    if (!el) return;
    if (el instanceof HTMLDetailsElement) el.open = true;
    el.querySelector('details')?.setAttribute('open', '');
    el.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
  }

  // ------------------------------------------------------------ pull to refresh (touch only)
  let startY = -1;
  let pulled = 0;
  const PULL = 70;
  // Home, Schedule, Jobs and every other screen without a form (noLiveRedraw tabs keep what's typed).
  const canPull = () => !viewing && (['home', 'schedule', 'jobs'].includes(current) || !tabs.find((x) => x.key === current)?.def.noLiveRedraw);
  mainCol.addEventListener('touchstart', (e) => {
    startY = window.scrollY <= 0 && canPull() ? e.touches[0].clientY : -1;
    pulled = 0;
  }, { passive: true });
  mainCol.addEventListener('touchmove', (e) => {
    if (startY < 0) return;
    pulled = e.touches[0].clientY - startY;
    ptr.className = 'ptr' + (pulled > 16 ? ' pull' : '') + (pulled > PULL ? ' ready' : '');
    ptr.textContent = pulled > PULL ? 'Release to refresh' : 'Pull to refresh';
  }, { passive: true });
  mainCol.addEventListener('touchend', () => {
    if (startY >= 0 && pulled > PULL) {
      ptr.className = 'ptr pull busy'; ptr.textContent = 'Refreshing';
      syncChecked = 0;
      forgetFrame(); // the next app frame read asks the server again
      expireHome(); // Home's 5-second cache doesn't skip a pull
      void draw().then(() => { ptr.className = 'ptr'; });
    } else ptr.className = 'ptr';
    startY = -1;
  });

  redrawCurrent = () => { void draw(); };
  unsubscribeSlow?.();
  unsubscribeSlow = onSlow((slow) => { if (!stale()) slowBar.hidden = !slow || !navigator.onLine; });
  // A #/ link tapped while the app is open (a post, a pasted link): go there. F68: set before the
  // first screen finishes drawing, so a link opened while Home is still loading isn't dropped.
  window.onhashchange = () => {
    if (stale()) return;
    const p = hashPath(window.location.hash);
    const t = p && resolveHash(p, hashTabs(), me.role === 'owner');
    takeHash();
    if (t && has(t.tab)) ctx.go(applyTarget(t), t.section);
  };
  await draw(undefined, link?.section ?? hashSection);
  // Every other screen's code loads in the background once this one is up (and is kept by the
  // service worker), so tab switches are instant and still work offline.
  const idle = (fn: () => void) => (typeof window.requestIdleCallback === 'function' ? window.requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1500));
  idle(() => preloadAll(nav.bar.map((t) => t.key)));
  // Offline taps (clock, check-in, Got it) saved on this phone go now and on reconnect (0031).
  startOutbox(me.id, (m) => { if (!stale()) ctx.refresh(m); });

  // Fresh tab list (module switches, partner money, editor roles): redraw the nav if it changed.
  void fresh.then(([p, s, r]) => {
    if (stale()) return;
    const before = navSig(), was = current;
    applyBase(p, r, s);
    if (navSig() !== before) drawNav();
    if (current !== was) void draw();
  });

  // Home's payload already has the badge counts (inbox, crew hub, hub): use them.
  window.removeEventListener('crewhub:badges', onHomeBadges);
  onHomeBadges = (e: Event) => { if (stale()) return; Object.assign(badges, (e as CustomEvent<Record<string, number>>).detail); drawNav(); };
  window.addEventListener('crewhub:badges', onHomeBadges);
  window.removeEventListener('crewhub:sync', onHomeSync);
  onHomeSync = (e: Event) => {
    if (stale()) return;
    homeSync = (e as CustomEvent<{ source: string; last: string | null; error: string | null }[]>).detail
      .map((x) => ({ source: x.source, last_synced: x.last, last_error: x.error }));
    void drawSync();
  };
  window.addEventListener('crewhub:sync', onHomeSync);

  // Live badges: a claim, request or ticket change anywhere updates the counts.
  unsubscribeBadges = onChanges(['name_claims', 'needs', 'tickets', 'notifications'], countBadges);
  // Inbox open: redraw it when a notification comes in or is read elsewhere (0021).
  unsubscribeInbox?.();
  let ti: number | undefined;
  unsubscribeInbox = onChanges(['notifications'], () => {
    if (viewing || current !== 'inbox') return;
    clearTimeout(ti); ti = window.setTimeout(() => { void draw(); }, 400);
  });

  // Live updates. Tabs with forms (noLiveRedraw) aren't redrawn so nothing half-typed is wiped.
  let t: number | undefined;
  unsubscribe = onChanges(['tickets', 'edits', 'hours', 'board', 'rsvps', 'shot_list', 'gear', 'needs', 'deliverables', 'hub_blocks'], () => {
    if (viewing || tabs.find((x) => x.key === current)?.def.noLiveRedraw) return;
    // Someone is typing in this tab, or has a fold with a form open (Request changes, Approve,
    // Send for review): don't wipe it. Checked again when the redraw is due, since the change
    // can land a moment before they start typing. The next change or tab switch redraws.
    const busy = () => {
      const a = document.activeElement;
      if (a && pane.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return true;
      return !!pane.querySelector('details[open] :is(textarea, input:not([type=checkbox]):not([type=radio]), select)');
    };
    if (busy()) return;
    clearTimeout(t); t = window.setTimeout(() => whenSettled(() => { if (!busy()) void draw(); }), 400);
  });
}

let onHomeBadges: (e: Event) => void = () => {};
let onHomeSync: (e: Event) => void = () => {};

// Back online: redraw the open tab so the saved copy is replaced by fresh data.
// One listener for the whole app; it calls whichever shell is current.
let redrawCurrent: (() => void) | null = null;
window.addEventListener('online', () => redrawCurrent?.());
window.addEventListener('offline', () => redrawCurrent?.());
