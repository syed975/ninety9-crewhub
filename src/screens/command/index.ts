// Command on Zuhayr's Home (owner only), under the Slate frame (Now, Next, Needs you).
// homepage.ts imports this file lazily after the first paint, so crew and partner never load
// it and Home's first JS stays small.
//
// Sections, in the old Command Center's order: Overview, Decisions, Tasks, Schedule, Crew,
// Sales, Money & team, Brain map, You today. A sticky row of chips jumps to each one (and opens
// it if folded). Folds are remembered on this phone. Layout (Me → Appearance): Standard,
// Compact, or Focus (hides Sales, Money & team and Brain map).
//
// Data: one command_center() call (0034, src/lib/command.ts), the saved copy first for an
// instant paint. With no copy and no answer (offline, or the RPC not deployed yet) every
// section says "Waiting for sync"; it never shows made-up numbers.
import '../../styles/command.css';
import { h } from '../../lib/dom';
import { commandIsFresh, fetchCommand, savedCommand } from '../../lib/command';
import { ccLayout } from '../../lib/look-layout';
import type { CommandCenter } from '../../lib/command-types';
import { clock, todayCentral } from '../../lib/when';
import { whenSettled } from '../../lib/undo';
import { askAgents, takeAgentsHash } from '../../lib/agentslink';
import { takePart } from '../../lib/deeplink';
import type { Ctx } from '../../modules/types';
import { open, type Env } from './parts';
import { overview } from './overview';
import { decisions, openDecisions, settleDecisions } from './decisions';
import { settleTasks, tasks } from './tasks';
import { schedule } from './schedule';
import { crew } from './crew';
import { sales, settleDeals } from './sales';
import { money } from './money';
import { brainmap } from './brainmap';
import { you } from './you';

const SECTIONS: { id: string; label: string; focus: boolean }[] = [
  { id: 'now', label: 'Now', focus: true },
  { id: 'overview', label: 'Overview', focus: true },
  { id: 'decisions', label: 'Decisions', focus: true },
  { id: 'tasks', label: 'Tasks', focus: true },
  { id: 'schedule', label: 'Schedule', focus: true },
  { id: 'crew', label: 'Crew', focus: true },
  { id: 'sales', label: 'Sales', focus: false },
  { id: 'money', label: 'Money & team', focus: false },
  { id: 'brainmap', label: 'Brain map', focus: false },
  { id: 'you', label: 'You today', focus: true },
];

// Me → Appearance → Layout redraws the mounted Command (one listener for the whole app).
let redrawOnLayout: () => void = () => {};
window.addEventListener('crewhub:cc-layout', () => redrawOnLayout());

/** Draw Command into host (an empty element under the frame). Safe to call again on redraw. */
export async function mountCommand(ctx: Ctx, host: HTMLElement): Promise<void> {
  if (ctx.me.role !== 'owner') return; // never for crew or partner (RLS refuses them anyway)
  if (takeAgentsHash()) { ctx.go('salesdesk'); return; } // #/command/agents (0042)
  let data: CommandCenter | null = await savedCommand();
  let offline = false;

  const env: Env = { ctx, today: todayCentral(), ready: !!data, redraw: () => draw(), reload: () => load() };

  const chips = () => {
    const lay = ccLayout();
    const nDec = data ? openDecisions(data).length : 0;
    const navb = (s: { id: string; label: string }) =>
      h('button', { type: 'button', class: 'cc-navb', onclick: (() => jump(s.id)) as EventListener }, s.label, s.id === 'decisions' && nDec ? h('b', {}, String(nDec)) : null);
    // Sales desk (0039) is its own screen; its chip sits right after Sales.
    // Agents (0042) opens Sales desk on its Agents tab: every agent, not only sales.
    const desk = h('button', { type: 'button', class: 'cc-navb', onclick: (() => ctx.go('salesdesk')) as EventListener }, 'Sales desk');
    const agents = h('button', { type: 'button', class: 'cc-navb', onclick: (() => { askAgents(); ctx.go('salesdesk'); }) as EventListener }, 'Agents');
    return h('nav', { class: 'cc-nav', 'aria-label': 'Command sections' }, ...SECTIONS.filter((s) => lay !== 'focus' || s.focus).flatMap((s) =>
      (s.id === 'sales' ? [navb(s), desk, agents] : s.id === 'crew' && lay === 'focus' ? [navb(s), desk, agents] : [navb(s)])));
  };

  const jump = (id: string) => {
    if (id === 'now') { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    const el = host.querySelector<HTMLElement>(`[data-sec="${id}"]`);
    if (!el) return;
    open(el);
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  function draw(): void {
    // No copy yet: an empty object, so every section shows "Waiting for sync" (never zeros).
    const d = (data ?? {}) as Partial<CommandCenter>;
    env.today = todayCentral();
    const lay = ccLayout();
    const parts: [string, () => HTMLElement][] = [
      ['overview', () => overview(d, env, jump)], ['decisions', () => decisions(d, env)], ['tasks', () => tasks(d, env)],
      ['schedule', () => schedule(d, env)], ['crew', () => crew(d, env)], ['sales', () => sales(d, env)],
      ['money', () => money(d, env)], ['brainmap', () => brainmap(d, env)], ['you', () => you(d, env)],
    ];
    const els = parts.filter(([id]) => lay !== 'focus' || SECTIONS.find((s) => s.id === id)!.focus).map(([id, fn]) => {
      try { return fn(); } catch (e) {
        console.error(e);
        return h('section', { class: 'cc-sec', 'data-sec': id }, h('p', { class: 'empty' }, 'This part didn\'t load. Pull down to try again.'));
      }
    });
    const y = window.scrollY;
    host.className = `command-cc ly-${lay}`;
    const note = offline ? h('p', { class: 'home-asof warn' }, data?.at?.now ? `Command offline · saved ${clock(data.at.now)}` : 'Command: waiting for sync') : null;
    host.replaceChildren(...[chips(), note, h('div', { class: 'cc-grid' }, ...els)].filter((x): x is HTMLElement => !!x));
    window.scrollTo({ top: y }); // a redraw (filter tap, undo) keeps the scroll where it was
  }

  async function load(): Promise<void> {
    const got = await fetchCommand();
    if (got) { data = got; offline = false; settleDecisions(data); settleTasks(data); settleDeals(data); }
    else offline = true;
    env.ready = true;
    whenSettled(() => { if (host.isConnected) draw(); });
  }

  redrawOnLayout = () => { if (host.isConnected) draw(); };
  draw();
  // #/command/<part> (F24, lib/deeplink.ts): scroll to that part once it's drawn, and again
  // after fresh data, since Home above it can still grow while it loads.
  const part = takePart();
  if (part) requestAnimationFrame(() => jump(part));
  if (!commandIsFresh()) await load();
  if (part) whenSettled(() => window.setTimeout(() => { if (host.isConnected) jump(part); }, 300));
}
