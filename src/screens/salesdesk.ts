// Sales desk (0039, owner only): Zuhayr runs the sales and research agents from Slate.
//
// Tabs: Warming (live convos by agent), Due today (0056: follow-ups by agent + Booking Intake items), Finalize (deals → a Notion Shoot → open tickets),
// Research (0059: leads by agent, niche and source, src/screens/research.ts),
// Agents (every Ninety9 agent since 0042, grouped Sales / Research / Deals desk / Ops / Build:
// open handoffs, last log, a command box, Outreach now / Research round now / Status check, and
// Tell everyone at the top) and Log (the last 50 commands). Command's "Agents" chip and the
// #/command/agents link open the Agents tab (src/lib/agentslink.ts). Every tab is drawn from sales_agents, so a new agent (Agents → Add)
// shows up everywhere with no code change.
//
// Nothing here talks to an agent directly. A command is a row; brain-sync writes it into the
// brain as a handoff note to that agent, which acts on it at its own next run. Agents'
// scheduled tasks are never edited, fired or moved from here.
import '../styles/salesdesk.css';
import '../styles/agents.css';
import '../styles/research.css';
import { h } from '../lib/dom';
import { takeAgentFeed, takeAgents, takeTellEveryone } from '../lib/agentslink';
import { peekItem } from '../lib/deeplink';
import {
  broadcast, fetchSalesDesk, finalizeFromProposal, finalizeLead, finalStatus, retryFinalize, saveAgent, sendCommand, whenText,
  type AgentKind, type CmdKind, type SalesDesk, type SdAgent, type SdLead,
} from '../lib/salesdesk';
import { toast } from '../lib/undo';
import { saveFinalizeBrief } from '../lib/brief';
import { briefForm } from './brief';
import { assignControl } from './assignmenu';
import { shootsForUrls } from '../lib/remote';
import { ago, dayShort } from '../lib/when';
import { agentFeed, type Feed } from '../lib/feed';
import { feedView, healthLine, leadsLine } from './agentfeed';
import { fetchSalesDue, type SalesDue } from '../lib/salesdue';
import { dueTab } from './salesdue';
import { researchView } from './research';
import { fetchQueues, queueSize, type AgentQueue, type Queues } from '../lib/agentqueue';
import type { Ctx } from '../modules/types';

type Tab = 'warming' | 'due' | 'finalize' | 'research' | 'agents' | 'log';
let tab: Tab = 'warming';
// Agents tab (0054): the agent cards, or the Feed of what agents reported to Slate.
let agentsView: 'cards' | 'feed' = 'cards';

const OUTREACH = 'Zuhayr asked for an outreach push now: do your outreach step first this run, max volume within your daily caps and Rules.md';
const RESEARCH = 'Zuhayr asked for a research round now: do your research step first this run, max volume within your daily caps and Rules.md';
const STATUS = 'Zuhayr asked for a status line: reply in your next log with Done / Blocked / Next in 3 lines';
const KINDS: AgentKind[] = ['sales', 'research', 'desk', 'ops', 'build'];
const KIND_LABEL: Record<AgentKind, string> = { sales: 'Sales', research: 'Research', desk: 'Deals desk', ops: 'Ops', build: 'Build' };
const KIND_CHIP: Record<AgentKind, string> = { sales: 'on', research: 'in', desk: 'ok', ops: '', build: '' };
const CMD_STATUS: Record<string, [string, string]> = { queued: ['Queued', 'wn'], exported: ['In the brain', 'in'], done: ['Done', 'ok'] };

const usd = (n: number | null | undefined) => (n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US'));
const link = (name: string, url: string | null) => (url && /^https:\/\//.test(url)
  ? h('a', { class: 'sd-nm', href: url, target: '_blank', rel: 'noopener' }, name) : h('b', { class: 'sd-nm' }, name));
const btn = (label: string, on: () => void, cls = 'btn small') => h('button', { type: 'button', class: cls, onclick: on as EventListener }, label);
const agentsN = (n: number) => `${n} agent${n === 1 ? '' : 's'}`;
const desk = (d: SalesDesk) => d.agents.find((a) => a.active && a.kind === 'desk') ?? null;

export async function salesDeskScreen(ctx: Ctx): Promise<HTMLElement> {
  const root = h('div', { class: 'salesdesk' });
  if (ctx.me.role !== 'owner') { root.append(h('p', { class: 'empty' }, 'Sales desk is for Zuhayr.')); return root; }
  let data: SalesDesk | null = null;
  let feed: Feed | null = null;
  let due: SalesDue | null = null; // Due today (0056)
  let queues: Queues | null = null; // Next up on each agent card (0059)
  let research: HTMLElement | null = null; // Research tab (0059): loads itself once per load()
  let shootIds = new Map<string, string>(); // Finalized: Notion Shoot URL → synced shoot (Assign ▾, 0052)
  if (takeAgents()) tab = 'agents';
  if (takeAgentFeed()) agentsView = 'feed';

  const draw = () => {
    if (!data) {
      root.replaceChildren(h('h2', {}, 'Sales desk'), h('p', { class: 'empty' }, 'Sales desk didn\'t load.'), btn('Try again', () => void load()));
      return;
    }
    const d = data;
    const warming = d.leads.filter((l) => l.warming);
    const fin = d.leads.filter((l) => l.finalize);
    const segs: [Tab, string, number | null][] = [['warming', 'Warming', warming.length],
      ['due', 'Due today', due ? due.followups.length + due.items.length : null], ['finalize', 'Finalize', fin.length],
      ['research', 'Research', null], ['agents', 'Agents', d.agents.filter((a) => a.active).length], ['log', 'Log', null]];
    const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sales desk' }, ...segs.map(([k, label, n]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === tab), onclick: (() => { tab = k; draw(); }) as EventListener },
        label, n != null ? h('span', { class: 'n' }, String(n)) : null)));
    const env: Env = { d, reload: load, ctx, shootIds, feed, redraw: draw, queues };
    const body = tab === 'warming' ? warmingTab(env, warming) : tab === 'due' ? dueTab(due, load) : tab === 'finalize' ? finalizeTab(env, fin)
      : tab === 'research' ? (research ??= researchView()) : tab === 'agents' ? agentsTab(env) : logTab(env);
    // Leads freshness (0054): amber over 15 min, red over 60, with Sync now.
    const asof = d.brain_at ? `Brain synced ${ago(d.brain_at).toLowerCase()}` : 'Brain not synced yet';
    root.replaceChildren(h('div', { class: 'sd-head' }, h('h2', {}, tab === 'agents' ? 'Agents' : 'Sales desk'), leadsLine(() => void load()),
      h('p', { class: 'meta muted' }, asof)), tabs, h('div', { id: 'sec-' + tab }, body));
  };

  async function load(): Promise<void> {
    [data, feed, due, queues] = await Promise.all([fetchSalesDesk(), agentFeed(), fetchSalesDue(), fetchQueues()]);
    research = null;
    shootIds = await shootsForUrls((data?.finals ?? []).map((f) => f.shoot_url).filter((u): u is string => !!u));
    // A link to one lead (0051) opens the segment it is on; the shell scrolls to it.
    const want = peekItem('salesdesk', 'lead');
    const l = want ? data?.leads.find((x) => x.id === want) : null;
    if (l) tab = l.finalize ? 'finalize' : 'warming';
    draw();
    // Remote control "Tell all agents" (0052): straight to the Tell everyone box.
    if (tab === 'agents' && takeTellEveryone()) {
      const box = root.querySelector<HTMLTextAreaElement>('.sd-everyone textarea');
      box?.scrollIntoView({ block: 'center' });
      box?.focus();
    }
  }

  root.append(h('h2', {}, 'Sales desk'), h('div', { class: 'skel', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' })));
  await load();
  return root;
}

interface Env { d: SalesDesk; reload: () => Promise<void>; ctx?: Ctx; shootIds?: Map<string, string>; feed?: Feed | null; redraw?: () => void; queues?: Queues | null }

// ---------------------------------------------------------------- Warming

function warmingTab(env: Env, leads: SdLead[]): HTMLElement {
  const { d } = env;
  if (!d.leads_synced_at) return h('p', { class: 'empty' }, 'Leads not connected yet. They show here once Notion Leads has synced.');
  if (!leads.length) return h('p', { class: 'empty' }, 'No warm conversations right now.');
  const groups = [...d.agents.filter((a) => a.active).map((a) => ({ agent: a as SdAgent | null, rows: leads.filter((l) => l.agent_id === a.id) })),
    { agent: null, rows: leads.filter((l) => !l.agent_id || !d.agents.some((a) => a.active && a.id === l.agent_id)) }].filter((g) => g.rows.length);
  return h('div', { class: 'sd-groups' }, ...groups.map((g) => h('section', { class: 'sd-group' },
    h('div', { class: 'sd-ghead' }, h('h3', {}, g.agent?.name ?? 'Unassigned'), h('span', { class: 'chip' }, `${g.rows.length} warm`)),
    h('ul', { class: 'sd-rows' }, ...g.rows.map((l) => warmRow(env, l, g.agent))))));
}

function warmRow(env: Env, l: SdLead, agent: SdAgent | null): HTMLElement {
  const late = !!l.follow_up && l.follow_up < env.d.today;
  const heat = l.stage != null ? `Heat ${l.stage}` : null;
  return h('li', { class: 'sd-lead', id: 'lead-' + l.id },
    h('div', { class: 'sd-top' }, link(l.business, l.url), heat ? h('span', { class: 'chip ' + ((l.stage ?? 0) >= 8 ? 'dg' : (l.stage ?? 0) >= 6 ? 'wn' : 'in') }, heat) : null,
      l.status ? h('span', { class: 'chip' }, l.status) : null),
    h('p', { class: 'sd-move' }, l.next_move ? `Next: ${l.next_move}` : 'No next move set'),
    h('p', { class: 'meta' }, h('span', { class: late ? 'late' : '' }, l.follow_up ? (late ? 'Follow-up late · ' : 'Follow up ') + dayShort(l.follow_up) : 'No follow-up set'),
      l.source ? ` · ${l.source}` : '', l.value ? ` · ${usd(l.value)}` : ''),
    h('div', { class: 'sd-acts' },
      btn(agent ? `Tell ${agent.name}…` : 'Tell an agent…', () => commandSheet(env, { agent, lead: l })),
      btn('Hand to another agent', () => handSheet(env, l, agent)),
      btn('Mark lost', () => lostSheet(env, l))));
}

// ---------------------------------------------------------------- Finalize

function finalizeTab(env: Env, leads: SdLead[]): HTMLElement {
  const { d } = env;
  const recent = d.finals.filter((f) => f.status !== 'done' || (f.done_at && Date.now() - Date.parse(f.done_at) < 3 * 864e5));
  const recentEl = recent.length ? h('section', { class: 'section' }, h('h3', {}, 'Finalized'), h('ul', { class: 'sd-rows' }, ...recent.map((f) => {
    const st: Record<string, [string, string]> = { queued: ['Sending', 'wn'], working: ['Creating Shoot', 'wn'], done: ['Shoot created', 'ok'], error: ['Didn\'t go through', 'dg'] };
    return h('li', { class: 'sd-lead' },
      h('div', { class: 'sd-top' }, h('b', { class: 'sd-nm' }, f.business), h('span', { class: 'chip ' + st[f.status][1] }, st[f.status][0])),
      h('p', { class: 'meta' }, [f.service, dayShort(f.day) + (f.start ? ' ' + f.start : ''), f.place, usd(f.price)].filter(Boolean).join(' · ')),
      f.status === 'error' ? h('p', { class: 'msg err' }, f.error ?? 'Unknown error') : null,
      h('div', { class: 'sd-acts' },
        f.shoot_url && /^https:\/\//.test(f.shoot_url) ? h('a', { class: 'btn small', href: f.shoot_url, target: '_blank', rel: 'noopener' }, 'Open Shoot') : null,
        f.status === 'error' ? btn('Try again', async () => { const e = await retryFinalize(f.id); toast(e ?? 'Trying again.'); await env.reload(); }) : null,
        // Once the Shoot has synced in: Assign ▾ right here (0052).
        f.shoot_url && env.ctx && env.shootIds?.get(f.shoot_url) ? assignControl(env.ctx, { shoot: env.shootIds.get(f.shoot_url)!, title: f.business }) : null),
      f.status === 'done' && f.shoot_url && !env.shootIds?.get(f.shoot_url) ? h('p', { class: 'meta muted' }, 'Assign shows here once the Shoot syncs in (about 5 min).') : null);
  }))) : null;
  if (!d.leads_synced_at) return h('div', {}, recentEl, h('p', { class: 'empty' }, 'Leads not connected yet.'));
  return h('div', {}, recentEl, h('section', { class: 'section' }, h('h3', {}, 'Ready to finalize'),
    leads.length ? h('ul', { class: 'sd-rows' }, ...leads.map((l) => h('li', { class: 'sd-lead', id: 'lead-' + l.id },
      h('div', { class: 'sd-top' }, link(l.business, l.url), h('span', { class: 'chip ' + (/Yes|Approved|Signed|Deposit|Booked/.test(l.deal_stage ?? '') ? 'ok' : 'in') }, l.deal_stage ?? '')),
      h('p', { class: 'meta' }, [l.value ? usd(l.value) : 'No price yet', l.deal_date ? 'event ' + dayShort(l.deal_date) : 'no date yet', l.owner_chat].filter(Boolean).join(' · ')),
      l.next_move ? h('p', { class: 'sd-move' }, `Next: ${l.next_move}`) : null,
      h('div', { class: 'sd-acts' }, btn('Finalize', () => finalizeSheet(env, l), 'btn small primary')))))
      : h('p', { class: 'empty' }, 'No deals waiting. Deals show here once Deal Desk moves a lead to Warm or later.')));
}

// ---------------------------------------------------------------- Agents

function agentsTab(env: Env): HTMLElement {
  const { d } = env;
  const groups = KINDS.map((k) => ({ k, list: d.agents.filter((a) => a.kind === k) })).filter((g) => g.list.length);
  const open = (env.feed?.reports ?? []).filter((r) => r.kind === 'task' && r.state === 'open').length;
  const view = (v: typeof agentsView, label: string) => h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(agentsView === v),
    onclick: (() => { agentsView = v; env.redraw?.(); }) as EventListener }, label);
  const sw = h('div', { class: 'fd-switch', role: 'group', 'aria-label': 'Agents view' }, view('cards', 'Cards'), view('feed', open ? `Feed (${open} open)` : 'Feed'));
  if (agentsView === 'feed') return h('div', { class: 'sd-agentstab' }, sw, feedView(env.feed ?? null, env.reload));
  return h('div', { class: 'sd-agentstab' }, sw, tellEveryone(env),
    h('div', { class: 'sd-acts sd-addrow' }, btn('Add agent', () => agentSheet(env, null))),
    groups.length ? h('div', { class: 'sd-groups' }, ...groups.map((g) => h('section', { class: 'sd-group', 'aria-label': KIND_LABEL[g.k] },
      h('div', { class: 'sd-ghead' }, h('h3', {}, KIND_LABEL[g.k]), h('span', { class: 'chip' }, String(g.list.filter((a) => a.active).length))),
      h('div', { class: 'sd-agents' }, ...g.list.map((a) => agentCard(env, a))))))
      : h('p', { class: 'empty' }, 'No agents yet. Add one.'),
    h('p', { class: 'meta muted' }, 'Commands go into the brain as a handoff note to the agent. It acts on it at its next run and marks it done there.'));
}

function agentCard(env: Env, a: SdAgent): HTMLElement {
  const { d } = env;
  const hand = d.handoffs.filter((x) => x.to.toLowerCase() === a.name.toLowerCase());
  const pending = d.commands.filter((c) => c.agent_id === a.id && c.status !== 'done');
  const chat = d.chats.find((c) => c.role.toLowerCase() === a.name.toLowerCase());
  const leadsToo = a.kind === 'sales' || a.kind === 'desk'; // ops, build and research agents own no leads
  const warm = d.leads.filter((l) => l.warming && l.agent_id === a.id).length;
  const box = h('textarea', { rows: '2', maxlength: '2000', placeholder: `Tell ${a.name} what to do`, 'aria-label': `Command for ${a.name}` }) as HTMLTextAreaElement;
  const send = btn('Send', async () => {
    if (!box.value.trim()) { toast('Write what the agent should do.'); return; }
    (send as HTMLButtonElement).disabled = true;
    const e = await sendCommand(a.name, 'command', box.value);
    (send as HTMLButtonElement).disabled = false;
    if (e) { toast(e); return; }
    box.value = '';
    toast(whenText(d, a.name));
    await env.reload();
  }, 'btn small primary');
  // One quick button per kind: Outreach now (sales), Research round now (research), Status check (ops, build).
  const quick: [string, CmdKind, string, boolean] | null = a.kind === 'sales' ? ['Outreach now', 'outreach', OUTREACH, true]
    : a.kind === 'research' ? ['Research round now', 'outreach', RESEARCH, true]
    : a.kind === 'ops' || a.kind === 'build' ? ['Status check', 'command', STATUS, false] : null;
  const push = quick && a.active ? btn(quick[0], async () => {
    const e = await sendCommand(a.name, quick[1], quick[2], null, quick[3]);
    toast(e ?? whenText(d, a.name));
    if (!e) await env.reload();
  }, 'btn small sd-push') : null;
  const stat = (label: string, v: string) => h('div', {}, h('dt', {}, label), h('dd', {}, v));
  return h('section', { class: 'sd-agent' + (a.active ? '' : ' off') },
    h('div', { class: 'sd-top' }, h('b', { class: 'sd-nm' }, a.name), h('span', { class: ('chip ' + KIND_CHIP[a.kind]).trim() }, KIND_LABEL[a.kind]),
      a.active ? null : h('span', { class: 'chip' }, 'Off'), h('span', { class: 'grow' }), btn('Edit', () => agentSheet(env, a))),
    healthLine(env.feed?.agents.find((x) => x.id === a.id)),
    h('p', { class: 'meta muted' }, [a.channel, leadsToo ? (a.match.length ? 'matches ' + a.match.join(', ') : 'no Owner chat match') : null].filter(Boolean).join(' · ')),
    h('dl', { class: 'sd-stats' + (leadsToo ? '' : ' three') },
      stat('Open handoffs', d.brain_at ? String(hand.length) : '—'),
      stat('From Slate, open', String(pending.length)),
      leadsToo ? stat('Warm leads', String(warm)) : null,
      stat('Last log', chat?.last_at ? ago(chat.last_at) : '—')),
    h('p', { class: 'meta sd-log' }, chat?.last_line ?? (d.brain_at ? 'No log in the last 3 days.' : 'Brain not synced yet.')),
    a.active && env.queues ? nextUp(env.queues[a.name]) : null,
    hand.length ? h('ul', { class: 'sd-hand' }, ...hand.slice(0, 3).map((x) => h('li', { class: x.overdue ? 'late' : '' }, x.title, x.due ? ` · due ${dayShort(x.due)}` : '')),
      hand.length > 3 ? h('li', { class: 'muted' }, `${hand.length - 3} more`) : null) : null,
    a.active ? h('div', { class: 'sd-cmd' }, box, h('div', { class: 'sd-acts' }, send, push)) : null);
}

// Next up (0059): what this agent reads at the start of its next run (the same lists go to
// .tools/state/agent-queues.json): Slate commands not done, follow-ups due, Pipeline cards
// where it has the next move. Folded when empty; first 3 of each.
function nextUp(q: AgentQueue | undefined): HTMLElement {
  const n = queueSize(q);
  if (!q || !n) return h('p', { class: 'meta muted' }, 'Next up: nothing queued.');
  const more = (len: number) => (len > 3 ? h('li', { class: 'muted' }, `${len - 3} more`) : null);
  const part = (label: string, items: HTMLElement[], len: number) => (len ? [h('li', { class: 'klbl' }, label), ...items.slice(0, 3), more(len)] : []);
  const ext = (label: string, url: string | null) => (url && /^https:\/\//.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener' }, label) : h('span', {}, label));
  return h('details', { class: 'sd-next', open: n <= 4 },
    h('summary', {}, `Next up · ${n}`),
    h('ul', {},
      ...part('From Slate', q.commands.map((c) => h('li', {}, c.urgent ? 'Urgent: ' : '', c.body.slice(0, 140),
        h('small', {}, [c.status === 'queued' ? 'Going to the brain' : 'In the brain', c.lead, ago(c.created_at)].filter(Boolean).join(' · ')))), q.commands.length),
      ...part('Follow-ups due', q.followups.map((f) => h('li', {}, ext(f.business, f.url),
        h('small', {}, [f.days_late > 0 ? `${f.days_late} day${f.days_late === 1 ? '' : 's'} late` : 'Due today', f.next_move].filter(Boolean).join(' · ')))), q.followups.length),
      ...part('Pipeline', q.pipeline.map((p) => h('li', {}, ext(p.client, p.url),
        h('small', {}, [p.what, p.stuck].filter(Boolean).join(' · ')))), q.pipeline.length)));
}

// Tell everyone: one command, one handoff note per active agent. The sheet lists who gets it.
function tellEveryone(env: Env): HTMLElement {
  const box = h('textarea', { rows: '2', maxlength: '2000', placeholder: 'One command for every agent', 'aria-label': 'Command for every agent' }) as HTMLTextAreaElement;
  const go = btn('Tell everyone', () => {
    if (!box.value.trim()) { toast('Write what every agent should do.'); return; }
    everyoneSheet(env, box);
  }, 'btn small primary');
  return h('section', { class: 'sd-everyone' }, h('h3', {}, 'Tell everyone'), box, h('div', { class: 'sd-acts' }, go));
}

function everyoneSheet(env: Env, box: HTMLTextAreaElement): void {
  const on = env.d.agents.filter((a) => a.active);
  if (!on.length) { toast('No agents are on.'); return; }
  const urgent = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const list = h('ul', { class: 'sd-who' }, ...KINDS.map((k) => ({ k, names: on.filter((a) => a.kind === k).map((a) => a.name) })).filter((g) => g.names.length)
    .map((g) => h('li', {}, h('span', { class: 'klbl' }, KIND_LABEL[g.k]), g.names.join(', '))));
  const body = box.value.trim();
  sheet(`Send to ${agentsN(on.length)}`, [
    h('p', { class: 'sd-body sd-quote' }, body), list,
    h('label', { class: 'cbx' }, urgent, 'Urgent: do it first on the next run'),
    h('p', { class: 'meta muted' }, 'Each agent gets its own handoff note in the brain and acts on it at its next run.'),
  ], `Send to ${agentsN(on.length)}`, async (msg) => {
    const r = await broadcast(body, on.map((a) => a.id), urgent.checked);
    if (r.error) return err(msg, r.error);
    box.value = '';
    toast(`Sent to ${agentsN(r.n ?? 0)}. Each gets it at its next run.`);
    void env.reload();
    return true;
  });
}

// ---------------------------------------------------------------- Log

function logTab(env: Env): HTMLElement {
  const rows = env.d.commands;
  if (!rows.length) return h('p', { class: 'empty' }, 'No commands sent yet.');
  return h('ul', { class: 'sd-rows sd-log-list' }, ...rows.map((c) => h('li', { class: 'sd-lead' },
    h('div', { class: 'sd-top' }, h('b', { class: 'sd-nm' }, c.agent), h('span', { class: 'chip' }, c.kind === 'command' ? 'Command' : c.kind === 'outreach' ? 'Outreach' : c.kind === 'remote' ? 'Remote' : 'Finalize'),
      c.urgent ? h('span', { class: 'chip dg' }, 'Urgent') : null, h('span', { class: 'chip ' + CMD_STATUS[c.status][1] }, CMD_STATUS[c.status][0])),
    h('p', { class: 'sd-body' }, c.body),
    h('p', { class: 'meta muted' }, [ago(c.created_at), c.lead, c.done_at ? 'done ' + ago(c.done_at).toLowerCase() : c.exported_at ? 'in the brain ' + ago(c.exported_at).toLowerCase() : null].filter(Boolean).join(' · ')))));
}

// ---------------------------------------------------------------- sheets

/** A bottom sheet with a title, fields and a primary button. Returns close(). */
function sheet(title: string, fields: (HTMLElement | null)[], primary: string, onSave: (msg: HTMLElement, save: HTMLButtonElement) => Promise<boolean>): void {
  const msg = h('p', { class: 'msg', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn primary big' }, primary) as HTMLButtonElement;
  const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel') as HTMLButtonElement;
  const dlg = h('dialog', { class: 'sheet sd-sheet', 'aria-label': title },
    h('div', { class: 'sheet-body' }, h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, title),
      h('div', { class: 'stack' }, ...fields), msg, h('div', { class: 'stack mt10' }, save, cancel))) as HTMLDialogElement;
  save.onclick = async () => {
    save.disabled = true;
    msg.className = 'msg';
    msg.textContent = '';
    const done = await onSave(msg, save);
    if (done) dlg.close(); else save.disabled = false;
  };
  cancel.onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
const fld = (label: string, el: HTMLElement, hint?: string) => h('label', { class: 'sd-field' }, h('span', { class: 'klbl' }, label), hint ? h('span', { class: 'field-hint' }, hint) : null, el);
const err = (msg: HTMLElement, text: string) => { msg.className = 'msg err'; msg.textContent = text; return false; };
const agentPick = (d: SalesDesk, sel: SdAgent | null, filter: (a: SdAgent) => boolean = () => true) =>
  h('select', {}, ...d.agents.filter((a) => a.active && filter(a)).map((a) => { const o = h('option', { value: a.name }, a.name) as HTMLOptionElement; o.selected = a.id === sel?.id; return o; })) as HTMLSelectElement;

function commandSheet(env: Env, o: { agent: SdAgent | null; lead?: SdLead; kind?: CmdKind; body?: string }): void {
  const pick = agentPick(env.d, o.agent);
  const body = h('textarea', { rows: '5', maxlength: '2000', placeholder: 'What should the agent do' }) as HTMLTextAreaElement;
  body.value = o.body ?? (o.lead ? `${o.lead.business}: ` : '');
  const urgent = h('input', { type: 'checkbox' }) as HTMLInputElement;
  sheet(o.lead ? `Tell an agent about ${o.lead.business}` : 'Tell an agent', [
    fld('Agent', pick), fld('Command', body), h('label', { class: 'cbx' }, urgent, 'Urgent: do it first on the next run'),
    h('p', { class: 'meta muted' }, 'It goes into the brain as a handoff note to this agent.'),
  ], 'Send', async (msg) => {
    if (!body.value.trim()) return err(msg, 'Write what the agent should do.');
    const e = await sendCommand(pick.value, o.kind ?? 'command', body.value, o.lead?.id ?? null, urgent.checked);
    if (e) return err(msg, e);
    toast(whenText(env.d, pick.value));
    void env.reload();
    return true;
  });
  body.focus();
}

function handSheet(env: Env, l: SdLead, from: SdAgent | null): void {
  const dd = desk(env.d);
  if (!dd) { toast('Add a Deals desk agent first (Agents → Add agent).'); return; }
  const to = agentPick(env.d, null, (a) => a.kind === 'sales' && a.id !== from?.id);
  const note = h('textarea', { rows: '3', maxlength: '600', placeholder: 'Why, or what to say first (optional)' }) as HTMLTextAreaElement;
  sheet(`Hand ${l.business} to another agent`, [fld('New owner', to), fld('Note', note),
    h('p', { class: 'meta muted' }, `${dd.name} sets Owner chat in Notion and passes the thread on.`)], 'Send to ' + dd.name, async (msg) => {
    if (!to.value) return err(msg, 'Pick an agent.');
    const text = `Move ${l.business} to ${to.value}: set Owner chat to ${to.value} in Notion (was ${l.owner_chat || 'empty'}) and hand them the thread with the last message and the price quoted.` +
      (note.value.trim() ? ` Zuhayr's note: ${note.value.trim()}` : '');
    const e = await sendCommand(dd.name, 'command', text, l.id);
    if (e) return err(msg, e);
    toast(whenText(env.d, dd.name));
    void env.reload();
    return true;
  });
}

function lostSheet(env: Env, l: SdLead): void {
  const dd = desk(env.d);
  if (!dd) { toast('Add a Deals desk agent first (Agents → Add agent).'); return; }
  const why = h('input', { type: 'text', maxlength: '300', placeholder: 'Went quiet, chose someone else…' }) as HTMLInputElement;
  sheet(`Mark ${l.business} lost`, [fld('Reason', why), h('p', { class: 'meta muted' }, `${dd.name} sets Status and Deal stage to Lost in Notion. Nothing changes until it runs.`)],
    'Send to ' + dd.name, async (msg) => {
      const text = `Zuhayr marked ${l.business} lost in Slate. Set Status Lost and Deal stage Lost, append a line to Notes, stop follow-ups, and tell ${l.owner_chat || 'the owner chat'}.` +
        (why.value.trim() ? ` Reason: ${why.value.trim()}` : '');
      const e = await sendCommand(dd.name, 'command', text, l.id);
      if (e) return err(msg, e);
      toast(whenText(env.d, dd.name));
      void env.reload();
      return true;
    });
}

function agentSheet(env: Env, a: SdAgent | null): void {
  const name = h('input', { type: 'text', maxlength: '60', placeholder: 'Same name the agent uses in handoffs' }) as HTMLInputElement;
  const kind = h('select', {}, ...KINDS.map((k) => { const o = h('option', { value: k }, KIND_LABEL[k]) as HTMLOptionElement; o.selected = (a?.kind ?? 'sales') === k; return o; })) as HTMLSelectElement;
  const channel = h('input', { type: 'text', maxlength: '80', placeholder: 'Email, Instagram, Nextdoor…' }) as HTMLInputElement;
  const match = h('input', { type: 'text', maxlength: '300', placeholder: 'Instagram Closer, Instagram' }) as HTMLInputElement;
  const sort = h('input', { type: 'number', min: '0', max: '9999', step: '1' }) as HTMLInputElement;
  const active = h('input', { type: 'checkbox' }) as HTMLInputElement;
  name.value = a?.name ?? ''; channel.value = a?.channel ?? ''; match.value = (a?.match ?? []).join(', ');
  sort.value = String(a?.sort ?? (Math.max(0, ...env.d.agents.map((x) => x.sort)) + 10)); active.checked = a?.active ?? true;
  sheet(a ? `Edit ${a.name}` : 'Add agent', [
    fld('Name', name, 'Must match the "to:" name in its handoffs'), fld('Kind', kind), fld('Channel', channel),
    fld('Owner chat match', match, 'Comma separated. Leads whose Owner chat contains one of these are this agent\'s.'),
    fld('Order', sort), h('label', { class: 'cbx' }, active, 'On'),
  ], 'Save', async (msg) => {
    const e = await saveAgent({ id: a?.id ?? null, name: name.value.trim(), kind: kind.value as AgentKind, channel: channel.value,
      match: match.value.split(',').map((s) => s.trim()).filter(Boolean), active: active.checked, sort: Number(sort.value) || 100 });
    if (e) return err(msg, e);
    toast(a ? 'Saved.' : `${name.value.trim()} added.`);
    void env.reload();
    return true;
  });
  name.focus();
}

/** A booking proposal (0052) the sheet is filled from: Home → Add to schedule?. */
export interface FromProposal {
  id: string; day: string | null; start: string | null; place: string | null; kind: string | null; source: string;
  /** Schedule grey ticket assigned before Confirm (0065): pre-ticked in Crew (matched on the first name). */
  crew?: string | null;
  /** A won deal from Deal Desk (0067): its price and deposit, filled in on the sheet. Zuhayr only. */
  price?: number | null; deposit?: number | null;
}

/** "7 PM" / "4:15 pm" / "14:30" → "19:00" for the time input, or ''. */
export function to24(t: string | null): string {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec((t ?? '').trim());
  if (!m) return '';
  let hh = Number(m[1]);
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && hh < 12) hh += 12;
  if (ap === 'am' && hh === 12) hh = 0;
  return hh > 23 ? '' : `${String(hh).padStart(2, '0')}:${m[2] ?? '00'}`;
}

/** Home → "Add to schedule?" → Add to schedule: this same Finalize sheet, filled from the proposal.
 *  A Lead proposal uses its lead; any other source makes the Shoot with no lead. */
export async function finalizeProposal(p: FromProposal & { client: string; lead_id: string | null }, onDone: () => void): Promise<void> {
  const d = await fetchSalesDesk();
  if (!d) { toast('Sales desk didn\'t load. Try again.'); return; }
  const lead = d.leads.find((x) => p.lead_id && x.id.replace(/-/g, '') === p.lead_id.replace(/-/g, ''));
  const l: SdLead = lead ?? { id: '', business: p.client, stage: null, status: null, warm: false, value: null, deposit: null, source: p.source, follow_up: null,
    url: null, deal_stage: null, owner_chat: null, next_move: null, move_due: null, deal_date: p.day, agent_id: null, warming: false, finalize: true };
  // A won deal's price and deposit fill the sheet when the lead has none (0067).
  const filled: SdLead = l.value == null && p.price != null ? { ...l, value: p.price, deposit: p.deposit ?? l.deposit } : l;
  finalizeSheet({ d, reload: async () => onDone() }, filled, p);
}

function finalizeSheet(env: Env, l: SdLead, from?: FromProposal): void {
  const { d } = env;
  const date = h('input', { type: 'date', min: d.today }) as HTMLInputElement;
  const day = from?.day ?? l.deal_date;
  date.value = day && day >= d.today ? day : '';
  const start = h('input', { type: 'time', step: '900' }) as HTMLInputElement;
  start.value = to24(from?.start ?? null);
  const hours = h('input', { type: 'number', min: '0.5', max: '24', step: '0.5' }) as HTMLInputElement;
  hours.value = '2';
  const place = h('input', { type: 'text', maxlength: '300', placeholder: 'Address or venue' }) as HTMLInputElement;
  place.value = from?.place ?? '';
  const type = h('select', {}, ...d.types.map((t) => h('option', { value: t }, t))) as HTMLSelectElement;
  const want = from?.kind?.toLowerCase();
  const pick = want ? d.types.find((t) => t.toLowerCase() === want) ?? d.types.find((t) => want.includes(t.toLowerCase()) || t.toLowerCase().includes(want)) : null;
  if (pick) type.value = pick;
  const open = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const crewBoxes = d.crew.map((n) => h('input', { type: 'checkbox', value: n }) as HTMLInputElement);
  const crewList = h('div', { class: 'sd-crew', hidden: true }, ...crewBoxes.map((b) => h('label', { class: 'cbx' }, b, b.value)));
  open.onchange = () => { crewList.hidden = open.checked; };
  // A grey ticket's assignee stays on when it's confirmed (0065).
  const keep = from?.crew?.split(' ')[0].toLowerCase();
  const hit = keep ? crewBoxes.find((b) => b.value.split(' ')[0].toLowerCase() === keep) : undefined;
  if (hit) { hit.checked = true; open.checked = false; crewList.hidden = false; }
  const price = h('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric' }) as HTMLInputElement;
  price.value = l.value ? String(l.value) : '';
  const deposit = h('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric' }) as HTMLInputElement;
  deposit.value = l.deposit != null ? String(l.deposit) : l.value ? String(Math.round(l.value / 2)) : '';
  const note = h('textarea', { rows: '2', maxlength: '1000', placeholder: 'Parking, contact on the day… (goes on the Shoot)' }) as HTMLTextAreaElement;
  // Job brief (0048): kept as a draft and laid over the Type's template when the Shoot syncs in.
  const brief = briefForm({ body: {}, contact_name: '', contact_phone: '', call_time: null }, { noCall: true });
  const briefBox = h('details', { class: 'fold' }, h('summary', {}, 'Brief for the crew (optional)'),
    h('p', { class: 'meta muted' }, 'Empty parts come from the template for this Type. The contact goes only to crew on the shoot.'), brief.el);
  sheet(`Finalize ${l.business}`, [
    h('div', { class: 'sd-two' }, fld('Date', date), fld('Start', start)),
    h('div', { class: 'sd-two' }, fld('Hours', hours), fld('Type', type)),
    fld('Place', place),
    h('label', { class: 'cbx' }, open, 'No crew yet: open tickets'), crewList,
    h('div', { class: 'sd-two' }, fld('Price', price, 'Zuhayr only'), fld('Deposit', deposit)),
    fld('Note', note),
    briefBox,
    h('p', { class: 'meta muted' }, (l.id ? 'Creates the Notion Shoot (no price on it), marks the lead Won, and sends ' : 'Creates the Notion Shoot (no price on it; there is no Notion lead to update) and sends ') + `${desk(d)?.name ?? 'Deal Desk'} the deal to confirm in writing, contract and deposit.`),
  ], 'Finalize', async (msg, save) => {
    if (!date.value) return err(msg, 'Pick a date.');
    if (!(Number(hours.value) > 0)) return err(msg, 'Enter the hours.');
    if (price.value === '' || Number(price.value) < 0) return err(msg, 'Enter the price.');
    const bl = brief.read().body;
    if ([...(bl.refs ?? []), bl.brand_link ?? ''].filter(Boolean).some((u) => !/^https:\/\/\S+$/.test(u))) return err(msg, 'Brief links must start with https://');
    const crew = open.checked ? [] : crewBoxes.filter((b) => b.checked).map((b) => b.value);
    if (!open.checked && !crew.length) return err(msg, 'Pick crew, or tick open tickets.');
    const r = await (from ? finalizeFromProposal : finalizeLead)({ lead: from?.id ?? l.id, day: date.value, start_time: start.value || null, hours: Number(hours.value), place: place.value.trim(),
      service: type.value, crew, price: Number(price.value), deposit: Number(deposit.value || 0), note: note.value.trim() });
    if (r.error) return err(msg, r.error);
    const b = brief.read();
    if (Object.keys(b.body).length || b.contact_name || b.contact_phone) {
      const be = await saveFinalizeBrief(r.id!, b);
      if (be) toast(`Brief not saved: ${be} Add it on the shoot page.`);
    }
    // Wait for the sales-desk function (it runs in a few seconds), up to ~30 s.
    save.textContent = 'Creating the Shoot…';
    for (let i = 0; i < 15; i++) {
      await new Promise((res) => setTimeout(res, 2000));
      const s = await finalStatus(r.id!);
      if (s?.status === 'done') { toast('Shoot created · tickets open in about 5 min'); void env.reload(); return true; }
      if (s?.status === 'error') { void env.reload(); save.textContent = 'Finalize'; return err(msg, `Didn't go through: ${s.error ?? 'unknown error'}. Try again from Finalize.`); }
    }
    toast('Queued. The Shoot is made when the sales-desk function runs.');
    void env.reload();
    return true;
  });
}
