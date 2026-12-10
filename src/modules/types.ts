// What every screen gets from the shell. Kept in its own file so screens can import the
// type without importing the registry (no import loops).
import type { Person } from '../lib/auth';
import type { ModuleRow } from '../lib/hub';

export interface Ctx {
  me: Person;
  /** Redraw the open tab, optionally with a status line ("Saved."). */
  refresh: (msg?: string) => void;
  /** Switch to another tab by module key, e.g. go('pay'). */
  go: (key: string) => void;
  /** Open someone's team page (owner/partner). RLS decides what actually loads. */
  openPerson: (personId: string) => void;
  /** Me tab: reopen the setup steps / the install guide. */
  editSetup: () => void;
  openInstall: () => void;
  /** Partner only: Zuhayr turned on settings.partner_money. */
  partnerMoney: boolean;
  /** The module's row from the modules table (label, config), if there is one. */
  row?: ModuleRow;
}

export interface ModuleDef {
  label: string;
  /** Who sees the tab when the modules table has no row for it. */
  roles: Person['role'][];
  sort: number;
  /** Off by default (future modules). The owner turns it on in Settings. */
  off?: boolean;
  /** Extra check on top of roles, e.g. Pay for the partner only with partner_money. */
  visible?: (ctx: Ctx) => boolean;
  /** Don't redraw this tab on live updates (it has a form people may be halfway through). */
  noLiveRedraw?: boolean;
  /** Draws the screen. */
  load: (ctx: Ctx) => Promise<HTMLElement> | HTMLElement;
}
