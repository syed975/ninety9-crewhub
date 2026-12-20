// What every screen gets from the shell. Kept in its own file so screens can import the
// type without importing the registry (no import loops).
import type { Person } from '../lib/auth';
import type { ModuleRow } from '../lib/hub';

export interface Ctx {
  me: Person;
  /** Redraw the open tab, optionally with a status line ("Saved."). */
  refresh: (msg?: string) => void;
  /** Switch to another tab by module key, e.g. go('pay'). `section` scrolls to the element
   *  with id "sec-<section>" on that screen (and opens it if it's a folded <details>). */
  go: (key: string, section?: string) => void;
  /** Leave a team page and go back to the tab it was opened from. */
  back: () => void;
  /** Open someone's team page (owner/partner). RLS decides what actually loads. */
  openPerson: (personId: string) => void;
  /** Me tab: reopen the setup steps / the install guide. */
  editSetup: () => void;
  openInstall: () => void;
  /** Partner only: Zuhayr turned on settings.partner_money. */
  partnerMoney: boolean;
  /** The module's row from the modules table (label, config), if there is one. */
  row?: ModuleRow;
  /** This person's bottom bar and the rest by hub (0032): Me's "Everything else" and the hubs
   *  list only what the person can open. */
  nav?: () => NavInfo;
}

export interface NavInfo { bar: { key: string; label: string }[]; more: { group: string; tabs: { key: string; label: string }[] }[] }

/** Bottom bar roles: the three database roles plus "editor" (crew who only edit or design). */
export type NavRole = Person['role'] | 'editor';

export interface ModuleDef {
  label: string;
  /** A different label per role, e.g. the people hub is "Team" for Zuhayr, "Crew" for Huzaifa.
   *  Used unless the modules row has its own label. */
  labels?: Partial<Record<Person['role'], string>>;
  /** Group in the More sheet and the laptop sidebar. The modules row's config.group wins. */
  group?: string;
  /** Bottom bar slot (1-4) per role (4 tabs, no More since 0032). The modules row's config.primary wins (0019). */
  primary?: Partial<Record<NavRole, number>>;
  /** Who sees the tab when the modules table has no row for it. */
  roles: Person['role'][];
  sort: number;
  /** Off by default (future modules). The owner turns it on in Settings. */
  off?: boolean;
  /** Extra check on top of roles, e.g. Pay for the partner only with partner_money. */
  visible?: (ctx: Ctx) => boolean;
  /** F68: not in the bar, sidebar or Me's list (a duplicate entry point). The route still works:
   *  links, search and its hub's row open it. */
  navHidden?: boolean;
  /** Don't redraw this tab on live updates (it has a form people may be halfway through). */
  noLiveRedraw?: boolean;
  /** Draws the screen. */
  load: (ctx: Ctx) => Promise<HTMLElement> | HTMLElement;
}
