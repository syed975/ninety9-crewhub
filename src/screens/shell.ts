// Signed-in app: tab bar + the current tab. The tabs come from the modules registry
// (src/modules/index.ts + the `modules` table, 0010). Redraws the open tab live when tickets,
// edits, hours or the board change (Supabase Realtime), so a grab shows up for everyone.
// Owner/partner can open anyone's team page from a roster; it replaces the tab until "Back".
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { myProfile, onChanges, settings, setupDone } from '../lib/data';
import { moduleRows } from '../lib/hub';
import { MODULES, tabsFor, type Ctx, type Tab } from '../modules';
import { personScreen } from './person';
import { setupScreen } from './setup';
import { installGuideSeen, installScreen } from './install';
import { resetSavedFlag, showingSavedSince } from '../lib/offline';
import { pendingClaimCount } from '../lib/claims';

// Only one live subscription at a time, even if sign-in events redraw the app.
let unsubscribe: (() => void) | null = null;
let unsubscribeClaims: (() => void) | null = null;

export async function shell(me: Person, mount: HTMLElement): Promise<void> {
  unsubscribe?.(); unsubscribe = null;
  unsubscribeClaims?.(); unsubscribeClaims = null;
  // Crew and partner finish setup first (owner skips it).
  if (me.role !== 'owner' && !(await setupDone(me.id))) {
    mount.replaceChildren(await setupScreen(me, () => { void shell(me, mount); }));
    return;
  }
  // First time on this device: show how to add CrewHub to the Home Screen + turn on notifications.
  if (!installGuideSeen()) {
    mount.replaceChildren(installScreen(me, () => { void shell(me, mount); }));
    return;
  }

  const [profile, s, rows] = await Promise.all([myProfile(me.id), me.role === 'partner' ? settings() : Promise.resolve(null), moduleRows()]);
  let current = sessionStorage.getItem('crewhub-tab') || '';
  let viewing: string | null = null; // person id of an open team page

  // "Edit my info" on Me reopens the setup steps, then comes back to the app.
  const editSetup = async () => {
    unsubscribe?.(); unsubscribe = null;
    mount.replaceChildren(await setupScreen(me, () => { void shell(me, mount); }));
  };
  const ctx: Ctx = {
    me,
    partnerMoney: !!s?.partner_money,
    refresh: (m) => { void draw(m); },
    go: (key) => { viewing = null; current = key; save(); void draw(); },
    openPerson: (id) => { viewing = id; void draw(); },
    editSetup: () => { void editSetup(); },
    openInstall: () => { mount.replaceChildren(installScreen(me, () => { void shell(me, mount); })); },
  };

  let tabs: Tab[] = tabsFor(rows, ctx);
  // Editors (editing/design only) get Edits first and no Availability, like v1.
  const roles = profile?.roles ?? [];
  const editor = me.role === 'crew' && roles.length > 0 && roles.every((r) => r === 'Editing' || r === 'Graphic design');
  if (editor) {
    const first = ['edits', 'deliv'];
    tabs = [...tabs.filter((t) => first.includes(t.key)), ...tabs.filter((t) => !first.includes(t.key) && t.key !== 'avail')];
  }
  if (!tabs.length) tabs = [{ key: 'me', label: 'Me', def: MODULES.me }]; // never leave someone with no tabs
  if (!tabs.some((t) => t.key === current)) current = tabs[0].key;
  const save = () => { try { sessionStorage.setItem('crewhub-tab', current); } catch { /* private mode */ } };

  const bar = h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
  const pane = h('div', { role: 'tabpanel' });
  const flash = h('p', { class: 'msg', role: 'status' });
  const offline = h('p', { class: 'offline', role: 'status', hidden: true });
  const header = h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'CrewHub')),
    h('span', { class: 'meta muted' }, me.name.split(' ')[0]));

  // Owner: count of name claims waiting, shown on the Crew hub tab (0 = no badge).
  const showClaims = me.role === 'owner' && tabs.some((t) => t.key === 'crewhub');
  let claimsWaiting = showClaims ? await pendingClaimCount() : 0;
  const drawBar = () => bar.replaceChildren(...tabs.map((t) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(!viewing && t.key === current),
    onclick: (() => ctx.go(t.key)) as EventListener,
  }, t.label, t.key === 'crewhub' && claimsWaiting > 0
    ? h('span', { class: 'n badge', 'aria-label': `${claimsWaiting} waiting for approval` }, String(claimsWaiting)) : null)));

  let drawing = 0;
  async function draw(msg?: string): Promise<void> {
    const n = ++drawing;
    drawBar();
    // Recount too (e.g. right after Approve), in case a Realtime event was missed.
    if (showClaims) void pendingClaimCount().then((c) => { if (c !== claimsWaiting) { claimsWaiting = c; drawBar(); } });
    if (msg !== undefined) flash.textContent = msg;
    resetSavedFlag();
    const tab = tabs.find((t) => t.key === current)!;
    const el = viewing ? await personScreen(ctx, viewing) : await tab.def.load({ ...ctx, row: tab.row });
    if (n !== drawing) return; // ignore stale draws
    pane.replaceChildren(el);
    // No signal: the screen is showing the last saved copy. Say so, with the time.
    offline.hidden = showingSavedSince === null;
    if (showingSavedSince !== null) {
      offline.textContent = 'Offline. Showing what was saved at ' +
        new Date(showingSavedSince).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '.';
    }
  }

  mount.replaceChildren(header, offline, bar, flash, pane);
  redrawCurrent = () => { void draw(); };
  await draw();

  // Live badge: a claim made or decided anywhere updates the count. Only the tab bar is
  // redrawn (Crew hub has reply boxes; it refreshes itself after Approve / Reject).
  if (showClaims) {
    unsubscribeClaims = onChanges(['name_claims'], () => {
      void pendingClaimCount().then((c) => { claimsWaiting = c; drawBar(); });
    });
  }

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

// Back online: redraw the open tab so the saved copy is replaced by fresh data.
// One listener for the whole app; it calls whichever shell is current.
let redrawCurrent: (() => void) | null = null;
window.addEventListener('online', () => redrawCurrent?.());
