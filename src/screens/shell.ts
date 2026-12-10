// Signed-in app: tab bar + the current tab. Redraws the open tab live when tickets,
// edits, hours or the board change (Supabase Realtime), so a grab shows up for everyone.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { myProfile, onChanges, settings, setupDone } from '../lib/data';
import { auditScreen } from './audit';
import { deliveriesScreen } from './deliveries';
import { payScreen } from './pay';
import { peopleScreen } from './people';
import { availabilityScreen } from './availability';
import { dashboardScreen } from './dashboard';
import { editsScreen } from './edits';
import { hoursScreen } from './hours';
import { hubScreen } from './hub';
import { meScreen } from './me';
import { setupScreen } from './setup';
import { installGuideSeen, installScreen } from './install';
import { resetSavedFlag, showingSavedSince } from '../lib/offline';
import { shootsScreen } from './shoots';

type Tab = 'dash' | 'hub' | 'shoots' | 'avail' | 'edits' | 'deliv' | 'hours' | 'people' | 'pay' | 'log' | 'me';
const LABEL: Record<Tab, string> = {
  dash: 'Dashboard', hub: 'Hub', shoots: 'Shoots', avail: 'Availability', edits: 'Edits', deliv: 'Deliveries',
  hours: 'Hours', people: 'People', pay: 'Pay', log: 'Log', me: 'Me',
};

// Only one live subscription at a time, even if sign-in events redraw the app.
let unsubscribe: (() => void) | null = null;

export async function shell(me: Person, mount: HTMLElement): Promise<void> {
  unsubscribe?.(); unsubscribe = null;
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

  // Editors (editing/design only) get Edits first and no Availability, like v1.
  const roles = (await myProfile(me.id))?.roles ?? [];
  const editor = me.role === 'crew' && roles.length > 0 && roles.every((r) => r === 'Editing' || r === 'Graphic design');
  const tabs: Tab[] = editor ? ['edits', 'deliv', 'hub', 'shoots', 'hours', 'me'] : ['hub', 'shoots', 'avail', 'edits', 'deliv', 'hours', 'me'];
  if (me.role !== 'crew') tabs.unshift('dash');
  // Owner-only pages. Partner sees Pay (read only) only when Zuhayr turns partner_money on.
  // These are just tabs; RLS blocks the data for anyone else regardless.
  const partnerMoney = me.role === 'partner' && !!(await settings())?.partner_money;
  if (me.role === 'owner') tabs.splice(tabs.indexOf('me'), 0, 'people', 'pay', 'log');
  else if (partnerMoney) tabs.splice(tabs.indexOf('me'), 0, 'pay');

  let current: Tab = (sessionStorage.getItem('crewhub-tab') as Tab) || tabs[0];
  if (!tabs.includes(current)) current = tabs[0];

  const bar = h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
  const pane = h('div', { role: 'tabpanel' });
  const flash = h('p', { class: 'msg', role: 'status' });
  const offline = h('p', { class: 'offline', role: 'status', hidden: true });
  const header = h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'CrewHub')),
    h('span', { class: 'meta muted' }, me.name.split(' ')[0]));

  let drawing = 0;
  const draw = async (msg?: string) => {
    const n = ++drawing;
    bar.replaceChildren(...tabs.map((t) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(t === current),
      onclick: (() => { current = t; try { sessionStorage.setItem('crewhub-tab', t); } catch { /* private mode */ } void draw(); }) as EventListener,
    }, LABEL[t])));
    if (msg !== undefined) flash.textContent = msg;
    const refresh = (m?: string) => { void draw(m); };
    resetSavedFlag();
    const el = await ({
      dash: () => dashboardScreen(me, refresh),
      hub: () => hubScreen(me, refresh),
      shoots: () => shootsScreen(me, refresh),
      avail: () => availabilityScreen(me, refresh),
      edits: () => editsScreen(me, refresh),
      deliv: () => deliveriesScreen(me, refresh),
      people: () => peopleScreen(me, refresh),
      pay: () => payScreen(me, refresh),
      log: () => auditScreen(me),
      hours: () => hoursScreen(me, refresh),
      me: () => meScreen(me, refresh, () => { void editSetup(); }, () => { mount.replaceChildren(installScreen(me, () => { void shell(me, mount); })); }),
    } as Record<Tab, () => Promise<HTMLElement>>)[current]();
    if (n !== drawing) return; // ignore stale draws
    pane.replaceChildren(el);
    // No signal: the screen is showing the last saved copy. Say so, with the time.
    offline.hidden = showingSavedSince === null;
    if (showingSavedSince !== null) {
      offline.textContent = 'Offline. Showing what was saved at ' +
        new Date(showingSavedSince).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '.';
    }
  };

  // "Edit my info" on Me reopens the setup steps, then comes back to the app.
  const editSetup = async () => {
    unsubscribe?.(); unsubscribe = null;
    mount.replaceChildren(await setupScreen(me, () => { void shell(me, mount); }));
  };

  mount.replaceChildren(header, offline, bar, flash, pane);
  redrawCurrent = () => { void draw(); };
  await draw();

  // Live updates. Availability isn't redrawn live so an unsaved grid isn't wiped.
  let t: number | undefined;
  unsubscribe = onChanges(['tickets', 'edits', 'hours', 'board', 'rsvps', 'shot_list', 'gear'], () => {
    // Don't redraw screens with forms people may be halfway through.
    if (current === 'avail' || current === 'people' || current === 'pay') return;
    clearTimeout(t); t = window.setTimeout(() => { void draw(); }, 400);
  });
}

// Back online: redraw the open tab so the saved copy is replaced by fresh data.
// One listener for the whole app; it calls whichever shell is current.
let redrawCurrent: (() => void) | null = null;
window.addEventListener('online', () => redrawCurrent?.());
