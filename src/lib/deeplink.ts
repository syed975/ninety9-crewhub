// Hash deep links (F24): #/<tab>[/<section>] for every module and every Command part.
//
//   #/salesdesk, #/sales-desk, #/deliveries, #/deliv, #/clients, #/booking-intake ...
//        a module, by its key or its label (lowercase, spaces as dashes).
//   #/deliveries/late        the module, scrolled to its section (id "sec-late").
//   #/command                Zuhayr's Home, where Command lives.
//   #/command/<part>         Home, scrolled to that Command part (overview, decisions, tasks,
//                            schedule, crew, sales, money, brainmap, you).
//   #/command/salesdesk      Sales desk.  #/command/agents: Sales desk on its Agents tab (0042).
//   #/<part>                 a Command part by itself (#/brainmap), when no tab has that name.
//
// A link to a tab this person doesn't have lands on Home (the shell already does that).
// The hash is read once and removed, like ?tab= (nav.ts). The ?tab= links keep working.
import { askAgents } from './agentslink';
import { hashPath, type HashTarget } from './hashroute';

export { CC_PARTS, hashPath, resolveHash, type HashTarget } from './hashroute';

// The Command part a link asked for, picked up once by Command after it draws.
let wantPart: string | null = null;
export function askPart(part: string): void { wantPart = part; }
export function takePart(): string | null { const p = wantPart; wantPart = null; return p; }

/** Read #/... once and remove it from the address bar. */
export function takeHash(): string[] | null {
  const p = hashPath(window.location.hash);
  if (p) history.replaceState(null, '', window.location.pathname + window.location.search);
  return p;
}

/** Apply a resolved link's side requests (Agents tab, Command part). Returns the tab. */
export function applyTarget(t: HashTarget): string {
  if (t.agents) askAgents();
  if (t.part) askPart(t.part);
  return t.tab;
}
