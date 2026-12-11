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
import type { Ctx, ModuleDef, NavRole } from './types';
import { auditScreen } from '../screens/audit';
import { bookingScreen } from '../screens/booking';
import { officeScreen } from '../screens/office';
import { availabilityScreen } from '../screens/availability';
import { commandScreen } from '../screens/dashboard';
import { creativeScreen } from '../screens/creative';
import { crewHubScreen } from '../screens/crewhub';
import { deliveriesScreen } from '../screens/deliveries';
import { editsScreen } from '../screens/edits';
import { gearScreen } from '../screens/gear';
import { homeScreen } from '../screens/homepage';
import { hoursScreen } from '../screens/hours';
import { hubScreen } from '../screens/hub';
import { inboxScreen } from '../screens/inbox';
import { meScreen } from '../screens/me';
import { payScreen } from '../screens/pay';
import { payrollScreen } from '../screens/payroll';
import { resourcesScreen } from '../screens/resources';
import { peopleScreen } from '../screens/people';
import { quoteScreen } from '../screens/quote';
import { settingsScreen } from '../screens/settings';
import { stubScreen } from '../screens/stub';
import { teamScreen } from '../screens/team';
import { scheduleScreen } from '../screens/schedule';
import { jobsScreen } from '../screens/jobs';
import { teamHubScreen } from '../screens/teamhub';
import { withEverything } from '../screens/everything';

export type { Ctx, ModuleDef, NavRole } from './types';

const ALL: Role[] = ['owner', 'partner', 'crew'];
const LEADS: Role[] = ['owner', 'partner'];

export const MODULES: Record<string, ModuleDef> = {
  // Bottom bars (0032, Slate): 4 tabs, no More. Everything else is reachable from Me
  // ("Everything else", grouped by hub) and from the laptop sidebar.
  //   owner   Home · Schedule · Jobs · Team      partner Home · Schedule · Edits · Crew
  //   crew    Home · Schedule · Jobs · Me        editor  Home · Edits · Jobs · Me
  // Groups are the hubs: Shoots, Edits, Crew, Money, Office, You.
  //
  // Home (0030): everyone's own dashboard and the tab the app opens on. It updates itself
  // (one call + Realtime), so the shell doesn't redraw it.
  home:     { label: 'Home', roles: ALL, sort: 1, group: 'You', primary: { owner: 1, partner: 1, crew: 1, editor: 1 }, noLiveRedraw: true, load: (c) => homeScreen(c) },
  // Schedule (0032): the shoot list plus the calendar views, and the shoot page. ?tab=shoots lands here.
  schedule: { label: 'Schedule', roles: ALL, sort: 2, group: 'Shoots', primary: { owner: 2, partner: 2, crew: 2 }, load: (c) => scheduleScreen(c) },
  // Jobs (0032): open jobs to grab, offers, my edits, my gear; leads also every ticket.
  jobs:     { label: 'Jobs', roles: ALL, sort: 3, group: 'Shoots', primary: { owner: 3, crew: 3, editor: 3 }, load: (c) => jobsScreen(c) },
  // The people hub (0032): Team for Zuhayr, Crew for Huzaifa.
  teamhub:  { label: 'Team', labels: { partner: 'Crew' }, roles: LEADS, sort: 4, group: 'Crew', primary: { owner: 4, partner: 4 }, load: (c) => teamHubScreen(c) },
  // Command: the owner's full page (ticket form, past jobs, sync details). Home shows its cards.
  dash:     { label: 'Command', roles: ['owner'], sort: 5, group: 'Office', primary: {}, load: (c) => commandScreen(c) },
  creative: { label: 'Creative', roles: LEADS, sort: 6, group: 'Edits', primary: {}, load: (c) => creativeScreen(c) },
  crewhub:  { label: 'Crew hub', roles: ['owner'], sort: 7, group: 'Crew', primary: {}, noLiveRedraw: true, load: (c) => crewHubScreen(c) },
  // Hub (0030): owner and partner (posts to the team). Crew get its content on Home; old ?tab=hub links land there.
  hub:      { label: 'Hub', roles: LEADS, sort: 10, group: 'Crew', primary: {}, load: (c) => hubScreen(c) },
  avail:    { label: 'Availability', roles: ALL, sort: 30, group: 'Crew', noLiveRedraw: true, load: (c) => availabilityScreen(c.me, c.refresh) },
  edits:    { label: 'Edits', roles: ALL, sort: 40, group: 'Edits', primary: { partner: 3, editor: 2 }, load: (c) => editsScreen(c) },
  deliv:    { label: 'Deliveries', roles: ALL, sort: 50, group: 'Shoots', primary: {}, load: (c) => deliveriesScreen(c.me, c.refresh) },
  hours:    { label: 'Hours', roles: ALL, sort: 60, group: 'Crew', primary: {}, load: (c) => hoursScreen(c.me, c.refresh) },
  team:      { label: 'Team', roles: ALL, sort: 72, group: 'Crew', load: (c) => teamScreen(c) },
  resources: { label: 'Resources', roles: ALL, sort: 74, group: 'Crew', noLiveRedraw: true, load: (c) => resourcesScreen(c) },
  people:   { label: 'People', roles: ['owner'], sort: 70, group: 'Crew', noLiveRedraw: true, load: (c) => peopleScreen(c.me, c.refresh, c.openPerson) },
  // Partner sees Pay (read only) only when Zuhayr turns partner_money on. RLS enforces it anyway.
  pay:      { label: 'Pay', roles: LEADS, sort: 80, group: 'Money', primary: {}, noLiveRedraw: true, visible: (c) => c.me.role !== 'partner' || c.partnerMoney, load: (c) => payScreen(c.me, c.refresh) },
  // Payroll (0022): same rule as Pay. Pay periods and lines are owner-only in RLS (partner with partner_money).
  payroll:  { label: 'Payroll', roles: LEADS, sort: 85, group: 'Money', noLiveRedraw: true, visible: (c) => c.me.role !== 'partner' || c.partnerMoney, load: (c) => payrollScreen(c) },
  log:      { label: 'Log', roles: ['owner'], sort: 90, group: 'Office', load: (c) => auditScreen(c.me) },
  settings: { label: 'Settings', roles: ['owner'], sort: 95, group: 'Office', noLiveRedraw: true, load: (c) => settingsScreen(c) },
  inbox:    { label: 'Inbox', roles: ALL, sort: 98, group: 'You', load: (c) => inboxScreen(c) },
  // Me: profile, hours, inbox, alerts, Appearance, then "Everything else" by hub (0032).
  me:       { label: 'Me', roles: ALL, sort: 100, group: 'You', primary: { crew: 4, editor: 4 }, load: async (c) => withEverything(c, await meScreen(c.me, c.refresh, c.editSetup, c.openInstall)) },

  // Future modules: off until built. Each is a placeholder screen for now.
  sales:    { label: 'Sales', roles: ['owner'], sort: 200, group: 'Office', off: true, load: (c) => stubScreen(c) },
  // Client prices: partner only with partner_money (like Pay). RLS on price_book/quotes enforces it anyway.
  quote:    { label: 'Quotes', roles: LEADS, sort: 210, group: 'Money', noLiveRedraw: true, visible: (c) => c.me.role !== 'partner' || c.partnerMoney, load: (c) => quoteScreen(c) },
  booking:  { label: 'Booking intake', roles: LEADS, sort: 220, group: 'Shoots', load: (c) => bookingScreen(c) },
  office:   { label: 'Office', roles: ['owner'], sort: 8, group: 'Office', noLiveRedraw: true, load: (c) => officeScreen(c) },
  gear:     { label: 'Gear', roles: ALL, sort: 45, group: 'Shoots', load: (c) => gearScreen(c) },
  // new modules above this line (scripts/new-module.sh adds them here)
};

export interface Tab { key: string; label: string; def: ModuleDef; row?: ModuleRow; group: string; primary: Partial<Record<NavRole, number>> }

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
    const cfg = row?.config ?? {};
    const group = typeof cfg.group === 'string' && cfg.group.trim() ? cfg.group : def.group ?? 'Other';
    const primary = isSlots(cfg.primary) ? cfg.primary : def.primary ?? {};
    const label = row?.label && row.label !== def.label ? row.label : def.labels?.[role] ?? def.label;
    out.push({ key, label, def, row, group, primary, sort: row?.sort ?? def.sort });
  }
  return out.sort((a, b) => a.sort - b.sort);
}

// config.primary must look like {"owner": 1, "crew": 3}. Anything else is ignored (defaults win).
function isSlots(v: unknown): v is Partial<Record<NavRole, number>> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((n) => typeof n === 'number');
}

// Hub order in Me's "Everything else" and the sidebar (0032). Unknown groups go after these, A to Z.
export const GROUPS = ['Shoots', 'Edits', 'Crew', 'Money', 'Office', 'Other', 'You'];

export interface Nav { bar: Tab[]; more: { group: string; tabs: Tab[] }[] }

/**
 * Split the tabs into the bottom bar (4 tabs, no More since 0032) and the grouped rest
 * (Me's "Everything else" and the laptop sidebar). Slots come from primary[role]; empty
 * slots fill in tab order.
 */
export function navFor(tabs: Tab[], role: NavRole): Nav {
  if (tabs.length <= 4) return { bar: tabs, more: [] };
  const slot = (t: Tab) => t.primary[role];
  const bar = tabs.filter((t) => slot(t) !== undefined).sort((a, b) => slot(a)! - slot(b)!).slice(0, 4);
  for (const t of tabs) if (bar.length < 4 && !bar.includes(t)) bar.push(t);
  const rest = tabs.filter((t) => !bar.includes(t));
  const names = [...new Set(rest.map((t) => t.group))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return { bar, more: names.map((group) => ({ group, tabs: rest.filter((t) => t.group === group) })) };
}
const rank = (g: string) => (GROUPS.includes(g) ? GROUPS.indexOf(g) : GROUPS.indexOf('Other') + 0.5);
