// Signed-in app frame. Phone: top bar + bottom tab bar (4 tabs + More sheet). Laptop
// (>=900px): left sidebar with every tab. Tabs come from the modules registry
// (src/modules/index.ts + the `modules` table, 0010; bar slots in config.primary, 0019).
//
// Opening the app lands on the role's home tab (src/lib/nav.ts). The first paint uses what
// this phone already has (saved module list, last snapshot of the screen), then fresh data
// replaces it. Redraws the open tab live when tickets, edits, hours or the board change
// (Supabase Realtime). Owner/partner can open anyone's team page; it replaces the tab until "Back".
import { h } from '../lib/dom';
import { icon } from '../lib/icons';
import type { Person } from '../lib/auth';
import { myProfile, onChanges, settings, setupDone, type Profile } from '../lib/data';
import { moduleRows, openNeedCount, syncStatus, type ModuleRow } from '../lib/hub';
import { MODULES, navFor, tabsFor, type Ctx, type Nav, type NavRole, type Tab } from '../modules';
import { personScreen } from './person';
import { setupScreen } from './setup';
import { installGuideSeen, installScreen } from './install';
import { loadSnap, peek, resetSavedFlag, saveSnap, showingSavedSince } from '../lib/offline';
import { pendingClaimCount } from '../lib/claims';
import { homeTab, saveTab, savedTab, takeDeepLink, takeNoteId } from '../lib/nav';
import { markRead, unreadCount } from '../lib/notify';
import { clearShootLink } from '../lib/shootlink';
import { searchButton } from './search';
import { startOutbox } from '../lib/outbox';

// Only one live subscription at a time, even if sign-in events redraw the app.
let unsubscribe: (() => void) | null = null;
let unsubscribeBadges: (() => void) | null = null;
let unsubscribeInbox: (() => void) | null = null;
let shellGen = 0; // a newer shell() call makes older ones stop

const EDITOR_ROLES = ['Editing', 'Graphic design'];
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
  let current = link?.tab ?? savedTab(me.id) ?? '';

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
    go: (key, section) => { clearShootLink(); viewing = null; current = has(key) ? key : homeTab(navRole, tabs.map((t) => t.key)); saveTab(me.id, current); closeSheet(); void draw(undefined, section); },
    back: () => { viewing = null; void draw(); },
    openPerson: (id) => { viewing = id; void draw(); },
    editSetup: () => { void editSetup(); },
    openInstall: () => { mount.replaceChildren(installScreen(me, () => { void shell(me, mount); })); },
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
  const fresh = Promise.all([myProfile(me.id), me.role === 'partner' ? settings() : Promise.resolve(null), moduleRows()]);
  const [savedProfile, savedRows] = await Promise.all([peek<Profile>(`profile:${me.id}`), peek<ModuleRow[]>('modules')]);
  if (savedRows) applyBase(savedProfile, savedRows, null);
  else { const [p, s, r] = await fresh; applyBase(p, r, s); }
  if (stale()) return;
  saveTab(me.id, current);

  // ------------------------------------------------------------ frame
  const title = h('h1', { class: 'title' });
  const syncDot = h('span', { class: 'sync', role: 'img', 'aria-label': 'Checking' });
  const initial = (me.name.trim()[0] || '?').toUpperCase();
  // Bell: unread notifications, opens Inbox (0021). Hidden if Zuhayr switches Inbox off.
  const bell = h('button', { type: 'button', class: 'bell', 'aria-label': 'Inbox', onclick: (() => ctx.go('inbox')) as EventListener }, icon('bell'));
  const drawBell = () => {
    const n = badges.inbox ?? 0;
    bell.hidden = !tabs.some((t) => t.key === 'inbox');
    bell.setAttribute('aria-label', n ? `Inbox, ${n} unread` : 'Inbox');
    bell.replaceChildren(icon('bell'), ...(n ? [badge(n)!] : []));
  };
  const syncText = h('span', { class: 'sync-t', 'aria-hidden': 'true' });
  // Brand line over the screen title, like the Command Center's "NINETY9 // COMMAND".
  const top = h('header', { class: 'topbar' },
    h('div', { class: 'tb-l' }, h('p', { class: 'tb-brand', 'aria-hidden': 'true' }, 'NINETY9', h('span', {}, ' // CREWHUB')), title),
    h('div', { class: 'top-right' },
      syncText,
      me.role === 'owner' ? h('button', { type: 'button', class: 'sync-btn', 'aria-label': 'Sync status', onclick: (() => ctx.go('dash', 'sync')) as EventListener }, syncDot) : syncDot,
      searchButton(ctx), // global search (0027), also Cmd/Ctrl+K
      bell,
      h('button', { type: 'button', class: 'avatar', 'aria-label': 'Me', onclick: (() => ctx.go('me')) as EventListener }, initial)));
  const side = h('nav', { class: 'side', 'aria-label': 'Sections' });
  const bar = h('nav', { class: 'tabbar', 'aria-label': 'Sections' });
  const sheet = h('dialog', { class: 'sheet', 'aria-label': 'More' }) as HTMLDialogElement;
  const ptr = h('div', { class: 'ptr', 'aria-hidden': 'true' });
  const offline = h('p', { class: 'offline', role: 'status', hidden: true });
  const pane = h('div', { class: 'pane', id: 'main' });
  const toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
  const mainCol = h('div', { class: 'main' }, top, offline, ptr, pane);
  mount.replaceChildren(h('div', { class: 'app' }, side, mainCol, bar, sheet, toastEl));

  // Tap outside the sheet (on the dimmed backdrop) closes it.
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
  function closeSheet(): void { if (sheet.open) sheet.close(); }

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
    const rest = nav.more.flatMap((g) => g.tabs);
    const more = rest.length ? h('button', {
      type: 'button', class: 'nav-item', 'aria-haspopup': 'dialog', 'aria-current': rest.some(isOn) ? 'page' : false,
      onclick: (() => sheet.showModal()) as EventListener,
    }, icon('more'), h('span', { class: 'lbl' }, 'More'), badge(rest.reduce((s, t) => s + (badges[t.key] ?? 0), 0))) : null;
    bar.replaceChildren(...nav.bar.map(item), ...(more ? [more] : []));

    const group = (name: string, list: Tab[]) => h('div', { class: 'nav-group' }, h('h2', {}, name), ...list.map(item));
    side.replaceChildren(
      h('div', { class: 'brand hx-brand' }, 'NINETY9', h('span', {}, ' // CREWHUB')),
      h('div', { class: 'nav-group' }, ...nav.bar.map(item)),
      ...nav.more.map((g) => group(g.group, g.tabs)));
    sheet.replaceChildren(h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }),
      ...nav.more.map((g) => group(g.group, g.tabs)),
      h('button', { type: 'button', class: 'btn mt10', onclick: closeSheet as EventListener }, 'Close')));
  }

  // Owner: name claims + open requests on Crew hub.
  let counting: number | undefined;
  const countBadges = () => {
    clearTimeout(counting);
    if (current === 'home' && !viewing) return; // Home sends its counts (crewhub:badges below): no extra requests
    counting = window.setTimeout(async () => {
      if (me.role === 'owner') {
        const [c, n] = await Promise.all([pendingClaimCount(), openNeedCount()]);
        badges.crewhub = c + n;
      } // crew: no Hub tab since 0030 (its counts are on Home)
      badges.inbox = await unreadCount();
      if (!stale()) drawNav();
    }, 300);
  };

  // Sync dot: green = up to date, amber = saved data or a sync is behind, red = offline or a sync error.
  let syncChecked = 0;
  let syncState: [string, string] = ['ok', 'Up to date'];
  async function drawSync(): Promise<void> {
    if (me.role === 'owner' && navigator.onLine && Date.now() - syncChecked > 60_000) {
      syncChecked = Date.now();
      const { state } = await syncStatus();
      const err = state.find((x) => x.last_error);
      const old = state.find((x) => !x.last_synced || Date.now() - new Date(x.last_synced).getTime() > 24 * 3600e3);
      syncState = err ? ['bad', `${err.source} sync error`] : old ? ['warn', `${old.source} sync is behind`] : ['ok', 'Sync up to date'];
    }
    const [cls, text] = !navigator.onLine ? ['bad', 'Offline'] : showingSavedSince !== null ? ['warn', 'Showing saved data'] : syncState;
    syncDot.setAttribute('class', 'sync ' + cls);
    syncDot.setAttribute('aria-label', text);
    syncDot.setAttribute('title', text);
    syncText.textContent = text;
  }

  // ------------------------------------------------------------ toast
  let toastT: number | undefined;
  const toast = (m: string) => {
    toastEl.textContent = m;
    toastEl.classList.add('show');
    clearTimeout(toastT);
    toastT = window.setTimeout(() => toastEl.classList.remove('show'), 3200);
  };

  // ------------------------------------------------------------ draw the open screen
  let drawing = 0;
  let shownKey = '';
  const skeleton = () => h('div', { class: 'skel', 'aria-busy': 'true', 'aria-label': 'Loading' },
    ...[1, 2, 3, 4, 5].map(() => h('div', { class: 'skel-row' })));

  async function draw(msg?: string, section?: string): Promise<void> {
    const n = ++drawing;
    const tab = tabs.find((t) => t.key === current)!;
    const key = viewing ? 'person:' + viewing : current;
    title.textContent = viewing ? 'Team page' : tab.label;
    document.title = `${title.textContent} · CrewHub`;
    drawNav();
    countBadges();
    if (msg) toast(msg);
    if (key !== shownKey) {
      // New screen: show its last snapshot (read only) or skeleton rows while it loads.
      window.scrollTo(0, 0);
      const snap = viewing ? null : await loadSnap(`${me.id}:${current}`);
      if (n !== drawing) return;
      if (snap) { const s = h('div', { class: 'snap', inert: true }); s.innerHTML = snap; pane.replaceChildren(s); }
      else pane.replaceChildren(skeleton());
    }
    top.classList.add('loading');
    resetSavedFlag();
    let el: HTMLElement;
    try {
      el = viewing ? await personScreen(ctx, viewing) : await tab.def.load({ ...ctx, row: tab.row });
    } catch {
      el = h('p', { class: 'empty' }, 'This page didn\'t load. Pull down or tap the tab to try again.');
    }
    if (n !== drawing) return; // ignore stale draws
    top.classList.remove('loading');
    pane.replaceChildren(el);
    shownKey = key;
    if (!viewing) void saveSnap(`${me.id}:${current}`, el.outerHTML);
    // No signal: the screen is showing the last saved copy. Say so, with the time.
    offline.hidden = showingSavedSince === null;
    if (showingSavedSince !== null) {
      offline.textContent = 'Offline. Showing what was saved at ' +
        new Date(showingSavedSince).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '.';
    }
    void drawSync();
    if (section) reveal(section);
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
  mainCol.addEventListener('touchstart', (e) => {
    startY = window.scrollY <= 0 && !sheet.open ? e.touches[0].clientY : -1;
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
      void draw().then(() => { ptr.className = 'ptr'; });
    } else ptr.className = 'ptr';
    startY = -1;
  });

  redrawCurrent = () => { void draw(); };
  await draw(undefined, link?.section);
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
    // Someone is typing in this tab: don't wipe it. The next change or tab switch redraws.
    const typing = document.activeElement;
    if (typing && pane.contains(typing) && /^(INPUT|TEXTAREA|SELECT)$/.test(typing.tagName)) return;
    clearTimeout(t); t = window.setTimeout(() => { void draw(); }, 400);
  });
}

let onHomeBadges: (e: Event) => void = () => {};

// Back online: redraw the open tab so the saved copy is replaced by fresh data.
// One listener for the whole app; it calls whichever shell is current.
let redrawCurrent: (() => void) | null = null;
window.addEventListener('online', () => redrawCurrent?.());
window.addEventListener('offline', () => redrawCurrent?.());
