// Hash deep links (F24): #/<tab>[/<section>] for every module and every Command part.
//
//   #/salesdesk, #/sales-desk, #/deliveries, #/deliv, #/clients, #/booking-intake ...
//        a module, by its key or its label (lowercase, spaces as dashes).
//   #/deliveries/late        the module, scrolled to its section (id "sec-late").
//   #/command                Zuhayr's Home, where Command lives.
//   #/command/<part>         Home, scrolled to that Command part (overview, decisions, tasks,
//                            schedule, crew, sales, money, brainmap, you).
//   #/command/salesdesk      Sales desk.  #/command/agents, #/agents: Remote → Agents, the Agents board (F70).
//   #/<part>                 a Command part by itself (#/brainmap), when no tab has that name.
//
// A link to a tab this person doesn't have lands on Home (the shell already does that).
// The hash is read once and removed, like ?tab= (nav.ts). The ?tab= links keep working.
import { askAgents } from './agentslink';
import { hashPath, type HashTarget } from './hashroute';
import { ITEM_IDS, parseLink, type Item, type ItemKind } from './notelink';
import { resolveTab } from './nav';
import { openShoot } from './shootlink';
import type { Ctx } from '../modules/types';
import '../styles/notelink.css';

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

// ---------------------------------------------------------------- exact items (0051)
// A notification can name one thing on a tab (a ticket, an edit, a lead, a reminder; notelink.ts).
// The link asks for it here; the shell scrolls to it after that tab draws (revealItem), and a tab
// with segments can peek first to open the right one (Sales desk: Warming or Finalize).

let wantItem: { tab: string; item: Item } | null = null;
export function askItem(tab: string, item: Item): void { wantItem = { tab, item }; }
/** The id of the item a link asked for on this tab, without using it up. */
export function peekItem(tab: string, kind: ItemKind): string | null {
  return wantItem?.tab === tab && wantItem.item.kind === kind ? wantItem.item.id : null;
}

/** After a tab draws: scroll to the asked-for item, open its folds and mark it for a moment. */
export function revealItem(tab: string, root: HTMLElement): void {
  if (wantItem?.tab !== tab) return;
  const { kind, id } = wantItem.item;
  wantItem = null;
  const el = ITEM_IDS[kind].map((p) => root.querySelector<HTMLElement>('#' + CSS.escape(p + id))).find(Boolean);
  if (!el) return; // gone (done, delivered, deleted): the tab itself is the best place
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
  if (el instanceof HTMLDetailsElement) el.open = true;
  el.classList.add('item-flash');
  window.setTimeout(() => el.classList.remove('item-flash'), 2400);
  el.scrollIntoView({ block: 'center' });
}

/** Open a notification link (Inbox, Home): the shoot page, or the tab with its item. false if unreadable. */
export function openLink(ctx: Ctx, link: string | null, from = 'inbox'): boolean {
  const l = parseLink(link);
  if (!l) return false;
  if (l.shoot) { openShoot(ctx, l.shoot, from, l.section); return true; }
  if (l.item) askItem(resolveTab(l.tab), l.item);
  ctx.go(l.tab, l.section);
  return true;
}
