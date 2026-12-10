// The modules registry: every tab the app can show, keyed like the `modules` table (0010).
//
// The shell reads the table (Zuhayr's on/off switches, who sees what, order) and draws
// the tabs listed here. A key in the table with no entry here is ignored; an entry here
// with no row in the table uses its defaults below. If the table can't be read at all,
// the defaults are the tab list, so the app still works.
//
// Switching a module on or off only changes the tabs. Who can read money or private data
// is decided by row-level security in the database, never here.
//
// Add a module: scripts/new-module.sh <key> "<Label>" (see README "How to add a module").
import type { Role } from '../lib/auth';
import type { ModuleRow } from '../lib/hub';
import type { Ctx, ModuleDef } from './types';
import { auditScreen } from '../screens/audit';
import { availabilityScreen } from '../screens/availability';
import { commandScreen } from '../screens/dashboard';
import { creativeScreen } from '../screens/creative';
import { crewHubScreen } from '../screens/crewhub';
import { deliveriesScreen } from '../screens/deliveries';
import { editsScreen } from '../screens/edits';
import { hoursScreen } from '../screens/hours';
import { hubScreen } from '../screens/hub';
import { meScreen } from '../screens/me';
import { payScreen } from '../screens/pay';
import { peopleScreen } from '../screens/people';
import { settingsScreen } from '../screens/settings';
import { shootsScreen } from '../screens/shoots';
import { stubScreen } from '../screens/stub';

export type { Ctx, ModuleDef } from './types';

const ALL: Role[] = ['owner', 'partner', 'crew'];
const LEADS: Role[] = ['owner', 'partner'];

export const MODULES: Record<string, ModuleDef> = {
  dash:     { label: 'Command', roles: ['owner'], sort: 5, load: (c) => commandScreen(c) },
  creative: { label: 'Creative', roles: LEADS, sort: 6, load: (c) => creativeScreen(c) },
  crewhub:  { label: 'Crew hub', roles: ['owner'], sort: 7, noLiveRedraw: true, load: (c) => crewHubScreen(c) },
  hub:      { label: 'Hub', roles: ALL, sort: 10, load: (c) => hubScreen(c) },
  shoots:   { label: 'Shoots', roles: ALL, sort: 20, load: (c) => shootsScreen(c.me, c.refresh) },
  avail:    { label: 'Availability', roles: ALL, sort: 30, noLiveRedraw: true, load: (c) => availabilityScreen(c.me, c.refresh) },
  edits:    { label: 'Edits', roles: ALL, sort: 40, load: (c) => editsScreen(c.me, c.refresh) },
  deliv:    { label: 'Deliveries', roles: ALL, sort: 50, load: (c) => deliveriesScreen(c.me, c.refresh) },
  hours:    { label: 'Hours', roles: ALL, sort: 60, load: (c) => hoursScreen(c.me, c.refresh) },
  people:   { label: 'People', roles: ['owner'], sort: 70, noLiveRedraw: true, load: (c) => peopleScreen(c.me, c.refresh, c.openPerson) },
  // Partner sees Pay (read only) only when Zuhayr turns partner_money on. RLS enforces it anyway.
  pay:      { label: 'Pay', roles: LEADS, sort: 80, noLiveRedraw: true, visible: (c) => c.me.role !== 'partner' || c.partnerMoney, load: (c) => payScreen(c.me, c.refresh) },
  log:      { label: 'Log', roles: ['owner'], sort: 90, load: (c) => auditScreen(c.me) },
  settings: { label: 'Settings', roles: ['owner'], sort: 95, noLiveRedraw: true, load: (c) => settingsScreen(c) },
  me:       { label: 'Me', roles: ALL, sort: 100, load: (c) => meScreen(c.me, c.refresh, c.editSetup, c.openInstall) },

  // Future modules: off until built. Each is a placeholder screen for now.
  sales:    { label: 'Sales', roles: ['owner'], sort: 200, off: true, load: (c) => stubScreen(c) },
  quote:    { label: 'Quotes', roles: LEADS, sort: 210, off: true, load: (c) => stubScreen(c) },
  booking:  { label: 'Booking intake', roles: ['owner'], sort: 220, off: true, load: (c) => stubScreen(c) },
  brain:    { label: 'Brain', roles: ['owner'], sort: 230, off: true, load: (c) => stubScreen(c) },
  // new modules above this line (scripts/new-module.sh adds them here)
};

export interface Tab { key: string; label: string; def: ModuleDef; row?: ModuleRow }

/**
 * The tabs this person sees: registry defaults, overridden by the modules table.
 * rows = null means the table couldn't be read; then only the defaults count.
 */
export function tabsFor(rows: ModuleRow[] | null, ctx: Ctx): Tab[] {
  const role = ctx.me.role;
  const out: (Tab & { sort: number })[] = [];
  for (const [key, def] of Object.entries(MODULES)) {
    const row = rows?.find((r) => r.key === key);
    const enabled = row ? row.enabled : !def.off;
    const roles = row ? row.roles : def.roles;
    // The owner can never switch Settings off for themselves (or they'd be locked out of it).
    const forced = key === 'settings' && role === 'owner';
    if (!forced && (!enabled || !roles.includes(role))) continue;
    if (def.visible && !def.visible({ ...ctx, row })) continue;
    out.push({ key, label: row?.label || def.label, def, row, sort: row?.sort ?? def.sort });
  }
  return out.sort((a, b) => a.sort - b.sort);
}
