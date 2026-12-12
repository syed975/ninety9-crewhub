// Remote control (0052, v2 in 0054): Zuhayr's buttons for the whole business, at the top of
// Home and Command and as its own screen (Office → Remote). Grouped:
//   Data       Sync Notion now, Sync leads now, Pull brain + agent feed now, Health check
//   Crew       Nudge availability, Remind unconfirmed crew, Make MEGA folders, Fill open jobs
//   Sales      Scan for bookings, Re-check deal clock, Send 7:30 brief now, Auto-book switch
//   Agents     Run agent (one), Tell everyone: these queue a command for the agent's NEXT run
//   Autopilot  the on/off switch of every Autopilot job, Run Autopilot now
// Each button shows its last run and result; the server refuses the same job again within
// 2 minutes (1 minute per agent). A run log lists the last 25. The top line says how fresh
// Notion Leads is (amber over 15 min, red over 60) with Sync now, and the lead counts.
import '../styles/remote.css';
import '../styles/autopilot.css';
import '../styles/feed.css';
import '../styles/pipeline.css';
import { h } from '../lib/dom';
import { remotePreview, remoteRun, type RemoteAction, type RemoteRun } from '../lib/remote';
import { leadsAgo, leadsTone, remoteAgent, remotePanel, setAutoBook, healthText, type Panel } from '../lib/feed';
import { JOBS, setJob } from '../lib/autopilot';
import { askAgents } from '../lib/agentslink';
import { pipelineStuck, type Stuck } from '../lib/pipeline';
import { ask } from '../lib/ask';
import { toast } from '../lib/undo';
import { ago, clock } from '../lib/when';
import type { Ctx } from '../modules/types';

type Group = 'data' | 'crew' | 'sales' | 'agents' | 'autopilot';
interface Btn { key: RemoteAction | 'fill'; label: string; hint: string; confirm?: 'remind' | 'nudge' }
const GROUPS: { key: Group; label: string; buttons: Btn[] }[] = [
  { key: 'data', label: 'Data', buttons: [
    { key: 'sync', label: 'Sync Notion now', hint: 'Shoots, leads, booking intake' },
    { key: 'leads', label: 'Sync leads now', hint: 'Notion Leads only' },
    { key: 'brain', label: 'Pull brain + agent feed', hint: 'Office, agents, Inbox/Slate reports' },
    { key: 'health', label: 'Health check', hint: 'Secrets and sync status' },
  ] },
  { key: 'crew', label: 'Crew', buttons: [
    { key: 'nudge', label: 'Nudge crew', hint: 'Next week availability empty', confirm: 'nudge' },
    { key: 'remind', label: "Remind tomorrow's shoots", hint: 'Call times in the next 48 h', confirm: 'remind' },
    { key: 'mega', label: 'Make MEGA folders', hint: 'Booked shoots, next 60 days' },
    { key: 'fill', label: 'Fill open jobs', hint: "Who's free, unfilled shoots" },
  ] },
  { key: 'sales', label: 'Sales', buttons: [
    { key: 'scan', label: 'Scan for bookings', hint: 'Leads, intake, Deal Desk, messages' },
    { key: 'dealclock', label: 'Re-check deal clock', hint: 'Deposits, balances, follow-through' },
    { key: 'brief', label: 'Send 7:30 brief now', hint: 'To you only' },
  ] },
  { key: 'agents', label: 'Agents', buttons: [] },
  { key: 'autopilot', label: 'Autopilot', buttons: [{ key: 'autopilot', label: 'Run Autopilot now', hint: 'Deal clock, pay status, intake, tickets' }] },
];

const POLL_MS = 3000;
const OPEN_KEY = 'crewhub-remote-open';
const NAMES: Record<string, string> = Object.fromEntries(GROUPS.flatMap((g) => g.buttons.map((b) => [b.key, b.label])));
NAMES.agent = 'Run agent';
NAMES.tell = 'Tell everyone';

function openGroups(full: boolean): Set<Group> {
  if (full) return new Set(GROUPS.map((g) => g.key));
  try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '["data"]') as Group[]); } catch { return new Set<Group>(['data']); }
}
function saveOpen(s: Set<Group>): void { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...s])); } catch { /* private mode */ } }

/** Draw the remote into host (owner only). Safe to call again; it keeps itself current.
 *  full: the Remote screen (every group open, open state not saved). */
export function mountRemote(ctx: Ctx, host: HTMLElement, full = false): void {
  if (ctx.me.role !== 'owner') return;
  let st: Panel | null = null;
  let stuck: Stuck | null = null; // Pipeline (0057): deals past their expected time
  let loaded = false;
  let timer: number | undefined;
  const busy = new Set<string>(); // tapped, waiting for the server
  const open = openGroups(full);
  let pick = ''; // the agent picked for Run agent

  const running = () => Object.values(st?.runs ?? {}).some((r) => r?.status === 'running');

  async function load(): Promise<void> {
    [st, stuck] = await Promise.all([remotePanel(), pipelineStuck()]);
    loaded = true;
    if (!host.isConnected) return;
    draw();
    window.clearTimeout(timer);
    if (running()) timer = window.setTimeout(() => void load(), POLL_MS);
  }

  function line(r: RemoteRun | undefined): HTMLElement {
    if (!loaded) return h('span', { class: 'rc-last skel-line' }, ' ');
    if (!r) return h('span', { class: 'rc-last muted' }, 'Not run yet');
    if (r.status === 'running') return h('span', { class: 'rc-last' }, h('span', { class: 'chip wn' }, 'Running'), ' since ', clock(r.started_at));
    return h('span', { class: 'rc-last' }, h('span', { class: 'chip ' + (r.status === 'ok' ? 'ok' : 'dg') }, r.status === 'ok' ? 'Done' : 'Failed'),
      ' ', ago(r.done_at ?? r.started_at), r.result ? h('span', { class: 'rc-res' }, r.result) : null);
  }

  async function tap(b: Btn): Promise<void> {
    if (b.key === 'fill') { void import('./whosfree').then((m) => { m.askUnfilled(); ctx.go('free'); }); return; }
    if (b.confirm) {
      const who = await remotePreview(b.confirm);
      if (!who) { toast("Couldn't load who gets it. Try again."); return; }
      if (!who.length) { toast(b.confirm === 'remind' ? 'Everyone has confirmed their call time.' : 'Everyone has next week set.'); return; }
      const names = who.map((w) => `${w.name.split(' ')[0]} (${w.what})`).join(', ');
      const n = new Set(who.map((w) => w.name)).size;
      if (!(await ask(b.confirm === 'remind' ? `Remind ${n} to confirm their call time?` : `Ask ${n} to set next week?`,
        `Send to ${n}`, names))) return;
    }
    await go(b.key, () => remoteRun(b.key as RemoteAction));
  }

  /** Mark busy, run, toast an error, reload. */
  async function go(key: string, fn: () => Promise<string | null>, ok?: string): Promise<void> {
    busy.add(key);
    draw();
    const err = await fn();
    busy.delete(key);
    if (err) toast(err); else if (ok) toast(ok);
    await load();
  }

  function button(b: Btn): HTMLElement {
    const r = b.key === 'fill' ? undefined : st?.runs?.[b.key as RemoteAction];
    const off = busy.has(b.key) || r?.status === 'running';
    const extra = b.key === 'scan' && st?.proposals ? `${st.proposals} waiting under Needs you` : null;
    return h('button', { type: 'button', class: 'rc-btn' + (off ? ' on' : ''), disabled: off, 'aria-busy': off ? 'true' : 'false',
      onclick: (() => void tap(b)) as EventListener },
    h('b', { class: 'rc-label' }, b.label),
    h('span', { class: 'rc-hint' }, extra ?? b.hint),
    b.key === 'fill' ? h('span', { class: 'rc-last muted' }, 'Opens the screen') : line(r));
  }

  function sw(on: boolean, label: string, flip: () => Promise<string | null>, done: string): HTMLElement {
    const el = h('button', { type: 'button', class: 'ap-switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on),
      'aria-label': `${label}: ${on ? 'on' : 'off'}` }, h('span', {})) as HTMLButtonElement;
    el.onclick = () => { el.disabled = true; void go('sw:' + label, flip, done); };
    return el;
  }

  // ------------------------------------------------------------ groups

  function agentsBody(): HTMLElement[] {
    const list = st?.agents ?? [];
    if (!loaded) return [h('div', { class: 'skel-row' })];
    if (!st) return [];
    if (!list.length) return [h('p', { class: 'empty' }, 'No agents are on. Add one under Sales desk → Agents.')];
    if (!list.some((a) => a.id === pick)) pick = list[0].id;
    const sel = h('select', { 'aria-label': 'Agent to run' }, ...list.map((a) => {
      const o = h('option', { value: a.id }, `${a.name} · ${healthText(a.last_at)}`) as HTMLOptionElement;
      o.selected = a.id === pick;
      return o;
    })) as HTMLSelectElement;
    sel.onchange = () => { pick = sel.value; draw(); };
    const cur = list.find((a) => a.id === pick)!;
    const last = st.agent_runs?.[pick];
    const run = h('button', { type: 'button', class: 'btn primary small', disabled: busy.has('agent'),
      onclick: (() => void go('agent', () => remoteAgent(pick), `Queued for ${cur.name}'s next run.`)) as EventListener }, 'Run agent');
    const all = st.agent_runs?.all;
    const tell = h('button', { type: 'button', class: 'btn small', onclick: (() => void tellSheet()) as EventListener }, 'Tell everyone');
    const feed = h('button', { type: 'button', class: 'btn small ghost', onclick: (() => { askAgents(); ctx.go('salesdesk'); }) as EventListener }, 'Open feed');
    return [
      h('div', { class: 'rc-agent' }, h('span', { class: `fd-dot ${cur.health}`, 'aria-hidden': 'true' }), sel, run),
      h('p', { class: 'rc-last' }, last ? `${last.result} · ${ago(last.started_at)}` : 'Not run from here yet. Runs at its next scheduled time.'),
      h('div', { class: 'sd-acts' }, tell, feed),
      all ? h('p', { class: 'rc-last' }, `Tell everyone: ${all.result} · ${ago(all.started_at)}`) : null,
      h('p', { class: 'meta muted' }, 'Agents are scheduled chats. Run agent and Tell everyone leave a note they pick up on their next run; nothing runs instantly.'),
    ].filter((x): x is HTMLElement => !!x);
  }

  async function tellSheet(): Promise<void> {
    // The Sales desk box lists who gets it; this is the quick version from the remote.
    const box = h('textarea', { rows: '3', maxlength: '2000', placeholder: 'One command for every agent', 'aria-label': 'Command for every agent' }) as HTMLTextAreaElement;
    const send = h('button', { type: 'button', class: 'btn primary big' }, `Send to ${st?.agents.length ?? 0} agents`) as HTMLButtonElement;
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel') as HTMLButtonElement;
    const dlg = h('dialog', { class: 'sheet ask', 'aria-label': 'Tell everyone' }, h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, 'Tell everyone'), box,
      h('p', { class: 'meta muted' }, 'Each agent gets it as a note at its next run.'),
      h('div', { class: 'stack mt10' }, send, cancel))) as HTMLDialogElement;
    send.onclick = () => {
      if (!box.value.trim()) { toast('Write what every agent should do.'); return; }
      const body = box.value;
      dlg.close();
      void go('tell', () => remoteAgent(null, body), 'Queued for every agent. Each gets it at its next run.');
    };
    cancel.onclick = () => dlg.close();
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    box.focus();
  }

  function salesExtra(): HTMLElement | null {
    if (!st) return null;
    const on = st.auto_book;
    return h('div', { class: 'rc-switch' },
      h('div', {}, h('b', {}, 'Auto-book confirmed bookings'),
        h('p', { class: 'meta muted' }, 'A confirmed date, time and known client goes straight on the schedule. You get Undo for 24 hours. Requests still wait for you.')),
      sw(on, 'Auto-book', () => setAutoBook(!on), `Auto-book ${on ? 'off' : 'on'}.`));
  }

  function autopilotExtra(): HTMLElement[] {
    if (!st) return [];
    return st.jobs.map((j) => h('div', { class: 'rc-switch' },
      h('div', {}, h('b', {}, JOBS[j.key]?.name ?? j.key),
        h('p', { class: 'meta muted' }, j.last_run_at ? `Last run ${ago(j.last_run_at)}${j.last_result ? ' · ' + j.last_result : ''}` : 'Not run yet.')),
      sw(j.enabled, JOBS[j.key]?.name ?? j.key, () => setJob(j.key, !j.enabled), `${JOBS[j.key]?.name ?? j.key} ${j.enabled ? 'off' : 'on'}.`)));
  }

  function group(g: (typeof GROUPS)[number]): HTMLElement {
    const d = h('details', { class: 'rc-group', id: 'rc-' + g.key, open: open.has(g.key) }) as HTMLDetailsElement;
    d.addEventListener('toggle', () => {
      if (d.open) open.add(g.key); else open.delete(g.key);
      if (!full) saveOpen(open);
    });
    const body: (HTMLElement | null)[] = [];
    if (g.buttons.length) body.push(h('div', { class: 'rc-grid' }, ...g.buttons.map(button)));
    if (g.key === 'sales') body.push(salesExtra());
    if (g.key === 'agents') body.push(...agentsBody());
    if (g.key === 'autopilot') body.push(...autopilotExtra());
    d.append(h('summary', {}, h('span', { class: 'klbl' }, g.label)), ...body.filter((x): x is HTMLElement => !!x));
    return d;
  }

  // ------------------------------------------------------------ top: leads freshness and counts

  function leadsTop(): HTMLElement | null {
    if (!st?.leads || !st.counts) return null;
    const at = st.leads.synced_at ?? st.leads.mirror_at;
    const tone = st.leads.error && !st.leads.setup ? 'dg' : leadsTone(at);
    const c = st.counts;
    const tile = (n: number, label: string) => h('button', { type: 'button', class: 'rc-count', onclick: (() => ctx.go('salesdesk')) as EventListener },
      h('b', { class: 'disp' }, String(n ?? 0)), h('span', {}, label));
    const r = st.runs?.leads;
    const syncing = busy.has('leads') || r?.status === 'running';
    return h('div', { class: 'rc-leads' },
      h('p', { class: 'rc-fresh' }, h('span', { class: `fd-dot ${tone}`, 'aria-hidden': 'true' }),
        h('span', { class: 'rc-fresh-t ' + tone }, st.leads.setup ? 'Leads need setup' : leadsAgo(at)),
        st.leads.error ? h('span', { class: 'muted' }, st.leads.setup ? ' · share Notion Leads with the CrewHub connection' : ' · last sync failed') : null,
        h('button', { type: 'button', class: 'btn small', disabled: syncing, onclick: (() => void go('leads', () => remoteRun('leads'))) as EventListener },
          syncing ? 'Syncing' : 'Sync now')),
      h('div', { class: 'rc-counts' }, tile(c.total, 'Leads'), tile(c.warm, 'Warm'), tile(c.contacted_week, 'Contacted this week'), tile(c.booked, 'Booked'),
        stuck ? h('button', { type: 'button', class: 'rc-count' + (stuck.count ? ' rc-stuck' : ''), id: 'rc-stuck',
          title: stuck.top.map((x) => `${x.reason}: ${x.client}`).join('\n') || undefined,
          onclick: (() => { void import('./pipeline').then((m) => { m.showStuck(); ctx.go('pipeline'); }); }) as EventListener },
        h('b', { class: 'disp' }, String(stuck.count)), h('span', {}, 'Stuck in pipeline')) : null));
  }

  function runLog(): HTMLElement | null {
    if (!st?.log?.length) return null;
    return h('details', { class: 'rc-log' }, h('summary', {}, `Run log (${st.log.length})`),
      h('ul', {}, ...st.log.map((x) => h('li', {},
        h('span', { class: 'chip ' + (x.status === 'ok' ? 'ok' : x.status === 'running' ? 'wn' : 'dg') }, x.status === 'ok' ? 'Done' : x.status === 'running' ? 'Running' : 'Failed'),
        ' ', h('b', {}, NAMES[x.action] ?? x.action), x.agent && x.action === 'agent' ? ` · ${x.agent}` : '', ' · ', ago(x.started_at),
        x.result ? h('span', { class: 'rc-res' }, x.result) : null))));
  }

  function draw(): void {
    const hr = st?.runs?.health;
    const sync = (hr?.detail?.sync as { source: string; last_synced: string | null; last_error: string | null }[] | undefined) ?? null;
    const health = sync && hr?.done_at && Date.now() - Date.parse(hr.done_at) < 30 * 60e3
      ? h('details', { class: 'rc-health', open: true }, h('summary', {}, 'Sync status'),
        h('ul', {}, ...sync.map((s) => h('li', { class: s.last_error ? 'bad' : '' }, h('b', {}, s.source), ' ',
          s.last_error ? s.last_error : s.last_synced ? 'ok · ' + ago(s.last_synced) : 'never'))))
      : null;
    host.replaceChildren(h('section', { class: 'rc' + (full ? ' full' : ''), id: 'sec-remote', 'aria-label': 'Remote control' },
      h('div', { class: 'rc-head' }, h('h2', { class: 'klbl' }, 'Remote'),
        st === null && loaded ? h('span', { class: 'meta muted' }, "Didn't load. Pull down to try again.") : null,
        h('span', { class: 'sp' }),
        !full ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => ctx.go('remote')) as EventListener }, 'Full remote') : null),
      loaded ? leadsTop() : h('div', { class: 'skel-row' }),
      ...GROUPS.map(group), health, runLog()));
  }

  draw();
  void load();
}

/** Office → Remote: the whole panel on its own screen. */
export async function remoteScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role !== 'owner') return h('p', { class: 'empty' }, 'Remote is for Zuhayr.');
  const host = h('div', { class: 'remote-screen' });
  mountRemote(ctx, host, true);
  return host;
}
