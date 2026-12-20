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
import { homeScreen } from '../screens/homepage';

// Home is in the first download; every other screen is its own chunk (F14: keeps the first
// load small on 4G). The shell preloads them all once Home is up (preloadAll), so switching
// tabs doesn't wait and the service worker has them for offline.
const S = {
  audit: () => import('../screens/audit'), booking: () => import('../screens/booking'), office: () => import('../screens/office'),
  avail: () => import('../screens/availability'), dash: () => import('../screens/dashboard'), creative: () => import('../screens/creative'),
  crewhub: () => import('../screens/crewhub'), deliv: () => import('../screens/deliveries'), edits: () => import('../screens/edits'),
  gear: () => import('../screens/gear'), hours: () => import('../screens/hours'), hub: () => import('../screens/hub'),
  inbox: () => import('../screens/inbox'), me: () => import('../screens/me'), everything: () => import('../screens/everything'),
  pay: () => import('../screens/pay'), payroll: () => import('../screens/payroll'), resources: () => import('../screens/resources'),
  people: () => import('../screens/people'), quote: () => import('../screens/quote'), settings: () => import('../screens/settings'),
  stub: () => import('../screens/stub'), team: () => import('../screens/team'), schedule: () => import('../screens/schedule'),
  jobs: () => import('../screens/jobs'), teamhub: () => import('../screens/teamhub'), clients: () => import('../screens/clients'),
};

/** Load every screen's code in the background, the bar's tabs first. */
export function preloadAll(first: string[] = []): void {
  const keys = [...first.filter((k) => k in S), ...Object.keys(S).filter((k) => !first.includes(k))] as (keyof typeof S)[];
  void keys.reduce((p, k) => p.then(() => S[k]().then(() => undefined, () => undefined)), Promise.resolve());
}

export type { Ctx, ModuleDef, NavRole } from './types';

const ALL: Role[] = ['owner', 'partner', 'crew'];
const LEADS: Role[] = ['owner', 'partner'];

export const MODULES: Record<string, ModuleDef> = {
  // Bottom bars (0032, Slate): 4 tabs, no More. Everything else is reachable from Me
  // ("Everything else", grouped by hub) and from the laptop sidebar.
  //   owner   Home · Schedule · Pipeline · Team  partner Home · Schedule · Edits · Crew
  //   crew    Home · Schedule · Jobs · Me        editor  Home · Edits · Jobs · Me
  // Groups are the hubs: Shoots, Edits, Crew, Sales, Money, Office, You (Sales split from Office in F68).
  //
  // Home (0030): everyone's own dashboard and the tab the app opens on. It updates itself
  // (one call + Realtime), so the shell doesn't redraw it.
  home:     { label: 'Home', roles: ALL, sort: 1, group: 'You', primary: { owner: 1, partner: 1, crew: 1, editor: 1 }, noLiveRedraw: true, load: (c) => homeScreen(c) },
  // Schedule (0032): the shoot list plus the calendar views, and the shoot page. ?tab=shoots lands here.
  schedule: { label: 'Schedule', roles: ALL, sort: 2, group: 'Shoots', primary: { owner: 2, partner: 2, crew: 2 }, load: async (c) => (await S.schedule()).scheduleScreen(c) },
  // Jobs (0032): open jobs to grab, offers, my edits, my gear; leads also every ticket.
  jobs:     { label: 'Jobs', roles: ALL, sort: 3, group: 'Shoots', primary: { crew: 3, editor: 3 }, load: async (c) => (await S.jobs()).jobsScreen(c) },
  // The people hub (0032): Team for Zuhayr, Crew for Huzaifa.
  teamhub:  { label: 'Team', labels: { partner: 'Crew' }, roles: LEADS, sort: 4, group: 'Crew', primary: { owner: 4, partner: 4 }, load: async (c) => (await S.teamhub()).teamHubScreen(c) },
  // Command: the owner's full page (ticket form, past jobs, sync details). Home shows its cards.
  // F68: out of the sidebar (Home and Remote cover it); Remote → Office and the sync dot open it.
  dash:     { label: 'Command', roles: ['owner'], sort: 5, group: 'Office', primary: {}, navHidden: true, load: async (c) => (await S.dash()).commandScreen(c) },
  creative: { label: 'Creative', roles: LEADS, sort: 6, group: 'Edits', primary: {}, load: async (c) => (await S.creative()).creativeScreen(c) },
  crewhub:  { label: 'Crew hub', roles: ['owner'], sort: 7, group: 'Crew', primary: {}, noLiveRedraw: true, load: async (c) => (await S.crewhub()).crewHubScreen(c) },
  // Hub (0030): owner and partner (posts to the team). Crew get its content on Home; old ?tab=hub links land there.
  // F68: called Posts everywhere (Team hub, Home); was "Hub", next to "Crew hub".
  hub:      { label: 'Posts', roles: LEADS, sort: 10, group: 'Crew', primary: {}, load: async (c) => (await S.hub()).hubScreen(c) },
  avail:    { label: 'Availability', roles: ALL, sort: 30, group: 'Crew', noLiveRedraw: true, load: async (c) => (await S.avail()).availabilityScreen(c.me, c.refresh) },
  edits:    { label: 'Edits', roles: ALL, sort: 40, group: 'Edits', primary: { partner: 3, editor: 2 }, load: async (c) => (await S.edits()).editsScreen(c) },
  deliv:    { label: 'Deliveries', roles: ALL, sort: 50, group: 'Shoots', primary: {}, load: async (c) => (await S.deliv()).deliveriesScreen(c) },
  hours:    { label: 'Hours', roles: ALL, sort: 60, group: 'Crew', primary: {}, load: async (c) => (await S.hours()).hoursScreen(c.me, c.refresh, c.me.role !== 'partner' || c.partnerMoney) },
  // The crew directory. Zuhayr and Huzaifa have the people hub in their bar, so for them it's "Crew list" (F14).
  team:      { label: 'Team', labels: { owner: 'Crew list', partner: 'Crew list' }, roles: ALL, sort: 72, group: 'Crew', load: async (c) => (await S.team()).teamScreen(c) },
  resources: { label: 'Resources', roles: ALL, sort: 74, group: 'Crew', noLiveRedraw: true, load: async (c) => (await S.resources()).resourcesScreen(c) },
  people:   { label: 'People', roles: ['owner'], sort: 70, group: 'Crew', noLiveRedraw: true, load: async (c) => (await S.people()).peopleScreen(c.me, c.refresh, c.openPerson) },
  // Partner sees Pay (read only) only when Zuhayr turns partner_money on. RLS enforces it anyway.
  pay:      { label: 'Pay', roles: LEADS, sort: 80, group: 'Money', primary: {}, noLiveRedraw: true, visible: (c) => c.me.role !== 'partner' || c.partnerMoney, load: async (c) => (await S.pay()).payScreen(c.me, c.refresh) },
  // Payroll (0022): same rule as Pay. Pay periods and lines are owner-only in RLS (partner with partner_money).
  payroll:  { label: 'Payroll', roles: LEADS, sort: 85, group: 'Money', noLiveRedraw: true, visible: (c) => c.me.role !== 'partner' || c.partnerMoney, load: async (c) => (await S.payroll()).payrollScreen(c) },
  log:      { label: 'Log', roles: ['owner'], sort: 90, group: 'Office', load: async (c) => (await S.audit()).auditScreen(c.me) },
  settings: { label: 'Settings', roles: ['owner'], sort: 95, group: 'Office', noLiveRedraw: true, load: async (c) => (await S.settings()).settingsScreen(c) },
  inbox:    { label: 'Inbox', roles: ALL, sort: 98, group: 'You', load: async (c) => (await S.inbox()).inboxScreen(c) },
  // Me: profile, hours, inbox, alerts, Appearance, then "Everything else" by hub (0032).
  me:       { label: 'Me', roles: ALL, sort: 100, group: 'You', primary: { crew: 4, editor: 4 }, load: async (c) => { const [m, e] = await Promise.all([S.me(), S.everything()]); return e.withEverything(c, await m.meScreen(c.me, c.refresh, c.editSetup, c.openInstall)); } },

  // Future modules: off until built. Each is a placeholder screen for now.
  sales:    { label: 'Sales', roles: ['owner'], sort: 200, group: 'Office', off: true, load: async (c) => (await S.stub()).stubScreen(c) },
  // Client prices: partner only with partner_money (like Pay). RLS on price_book/quotes enforces it anyway.
  quote:    { label: 'Quotes', roles: LEADS, sort: 210, group: 'Money', noLiveRedraw: true, visible: (c) => c.me.role !== 'partner' || c.partnerMoney, load: async (c) => (await S.quote()).quoteScreen(c) },
  booking:  { label: 'Booking intake', roles: LEADS, sort: 220, group: 'Shoots', load: async (c) => (await S.booking()).bookingScreen(c) },
  office:   { label: 'Office', roles: ['owner'], sort: 8, group: 'Office', noLiveRedraw: true, load: async (c) => (await S.office()).officeScreen(c) },
  gear:     { label: 'Gear', roles: ALL, sort: 45, group: 'Shoots', load: async (c) => (await S.gear()).gearScreen(c) },
  clients:  { label: 'Clients', roles: ['owner'], sort: 96, group: 'Sales', noLiveRedraw: true, load: async (c) => (await S.clients()).clientsScreen(c) },
  // Sales desk (0039): Zuhayr runs the sales and research agents (Warming, Finalize, Agents, Log).
  salesdesk: { label: 'Sales desk', roles: ['owner'], sort: 9, group: 'Sales', noLiveRedraw: true, load: async (c) => (await import('../screens/salesdesk')).salesDeskScreen(c) },
  // Who's free (0044): the team's week of Availability and the open jobs to fill. Leads only.
  free:     { label: "Who's free", roles: LEADS, sort: 31, group: 'Crew', load: async (c) => (await import('../screens/whosfree')).whosFreeScreen(c) },
  // Autopilot (0046): the jobs Slate runs on its own, deal reminders, numbers, retainers, recurring shoots. Owner only.
  autopilot: { label: 'Autopilot', roles: ['owner'], sort: 11, group: 'Office', noLiveRedraw: true, load: async (c) => (await import('../screens/autopilot')).autopilotScreen(c) },
  // Job templates (0048): the brief every new shoot starts from, per Type and client kind.
  jobtemplates: { label: 'Job templates', roles: ['owner'], sort: 97, group: 'Office', noLiveRedraw: true, load: async (c) => (await import('../screens/jobtemplates')).jobTemplatesScreen(c) },
  // Remote (0054; the cockpit since 0065): today, hot leads, approvals, money, agents, actions, command, decisions. Owner only.
  remote: { label: 'Remote', roles: ['owner'], sort: 7, group: 'Office', noLiveRedraw: true, load: async (c) => (await import('../screens/cockpit')).cockpitScreen(c) },
  // Pipeline (0057): every deal from research to paid. Owner's bar slot 3 (Jobs moved to the sidebar); partner without money.
  pipeline: { label: 'Pipeline', roles: LEADS, sort: 6, group: 'Sales', primary: { owner: 3 }, noLiveRedraw: true, load: async (c) => (await import('../screens/pipeline')).pipelineScreen(c) },
  agents: { label: 'Agents', roles: ['partner'], sort: 11, group: 'Office', load: async (c) => (await import('../screens/agentboard')).agentsScreen(c) }, // F70 (0082): Huzaifa's Agents board; Zuhayr's is Remote → Agents
  research: { label: 'Research', roles: LEADS, sort: 10, group: 'Sales', noLiveRedraw: true, load: async (c) => (await import('../screens/research')).researchScreen(c) }, // F43 (0059): leads by agent, niche, source; partner without money
  stats: { label: 'Stats', roles: LEADS, sort: 7, group: 'Money', noLiveRedraw: true, load: async (c) => (await import('../screens/stats')).statsScreen(c) }, // F58 (0069): money, sales, delivery numbers; partner without money
  tickets: { label: 'Tickets', roles: LEADS, sort: 3, group: 'Shoots', noLiveRedraw: true, load: async (c) => (await import('../screens/ticketmgr')).ticketsScreen(c) }, // F62 (0074): manage, edit, remove, make tickets; partner read only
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
export const GROUPS = ['Shoots', 'Edits', 'Crew', 'Sales', 'Money', 'Office', 'Other', 'You']; // Sales: F68

export interface Nav { bar: Tab[]; more: { group: string; tabs: Tab[] }[] }

/**
 * Split the tabs into the bottom bar (4 tabs, no More since 0032) and the grouped rest
 * (Me's "Everything else" and the laptop sidebar). Slots come from primary[role]; empty
 * slots fill in tab order.
 */
export function navFor(tabs: Tab[], role: NavRole): Nav {
  if (tabs.filter((t) => !t.def.navHidden).length <= 4) return { bar: tabs.filter((t) => !t.def.navHidden), more: [] };
  const slot = (t: Tab) => t.primary[role];
  tabs = tabs.filter((t) => !t.def.navHidden); // F68: reachable, just not listed
  const bar = tabs.filter((t) => slot(t) !== undefined).sort((a, b) => slot(a)! - slot(b)!).slice(0, 4);
  for (const t of tabs) if (bar.length < 4 && !bar.includes(t)) bar.push(t);
  const rest = tabs.filter((t) => !bar.includes(t));
  const names = [...new Set(rest.map((t) => t.group))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return { bar, more: names.map((group) => ({ group, tabs: rest.filter((t) => t.group === group) })) };
}
const rank = (g: string) => (GROUPS.includes(g) ? GROUPS.indexOf(g) : GROUPS.indexOf('Other') + 0.5);
