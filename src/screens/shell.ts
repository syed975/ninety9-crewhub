// Signed-in app: tab bar + the current tab. Redraws the open tab live when tickets,
// edits, hours or the board change (Supabase Realtime), so a grab shows up for everyone.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { myProfile, onChanges, setupDone } from '../lib/data';
import { availabilityScreen } from './availability';
import { dashboardScreen } from './dashboard';
import { editsScreen } from './edits';
import { hoursScreen } from './hours';
import { hubScreen } from './hub';
import { meScreen } from './me';
import { setupScreen } from './setup';
import { shootsScreen } from './shoots';

type Tab = 'dash' | 'hub' | 'shoots' | 'avail' | 'edits' | 'hours' | 'me';
const LABEL: Record<Tab, string> = {
  dash: 'Dashboard', hub: 'Hub', shoots: 'Shoots', avail: 'Availability', edits: 'Edits', hours: 'Hours', me: 'Me',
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

  // Editors (editing/design only) get Edits first and no Availability, like v1.
  const roles = (await myProfile(me.id))?.roles ?? [];
  const editor = me.role === 'crew' && roles.length > 0 && roles.every((r) => r === 'Editing' || r === 'Graphic design');
  const tabs: Tab[] = editor ? ['edits', 'hub', 'shoots', 'hours', 'me'] : ['hub', 'shoots', 'avail', 'edits', 'hours', 'me'];
  if (me.role !== 'crew') tabs.unshift('dash');

  let current: Tab = (sessionStorage.getItem('crewhub-tab') as Tab) || tabs[0];
  if (!tabs.includes(current)) current = tabs[0];

  const bar = h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
  const pane = h('div', { role: 'tabpanel' });
  const flash = h('p', { class: 'msg', role: 'status' });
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
    const el = await ({
      dash: () => dashboardScreen(me, refresh),
      hub: () => hubScreen(me, refresh),
      shoots: () => shootsScreen(me, refresh),
      avail: () => availabilityScreen(me, refresh),
      edits: () => editsScreen(me, refresh),
      hours: () => hoursScreen(me, refresh),
      me: () => meScreen(me, refresh, () => { void editSetup(); }),
    } as Record<Tab, () => Promise<HTMLElement>>)[current]();
    if (n === drawing) pane.replaceChildren(el); // ignore stale draws
  };

  // "Edit my info" on Me reopens the setup steps, then comes back to the app.
  const editSetup = async () => {
    unsubscribe?.(); unsubscribe = null;
    mount.replaceChildren(await setupScreen(me, () => { void shell(me, mount); }));
  };

  mount.replaceChildren(header, bar, flash, pane);
  await draw();

  // Live updates. Availability isn't redrawn live so an unsaved grid isn't wiped.
  let t: number | undefined;
  unsubscribe = onChanges(['tickets', 'edits', 'hours', 'board'], () => {
    if (current === 'avail') return;
    clearTimeout(t); t = window.setTimeout(() => { void draw(); }, 400);
  });
}
