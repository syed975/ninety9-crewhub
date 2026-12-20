// Remote control (0052, v2 in 0054, cleaned up in 0062): Zuhayr's buttons for the whole business,
// on Command (when scrolled into view) and as its own screen (Office → Remote); Home shows a small
// summary from its own data instead (remotesummary.ts, F49). Phone first: the top
// answers "is everything OK and what needs me", the rest is compact rows.
//   Status strip  Leads freshness (Sync now) · Stuck in pipeline · Needs you · last Health check
//   Sync everything  Notion, leads, brain + agent feed and Autopilot in one tap (remote_run_all)
//   Data / Crew / Sales  one 44px row per button: status dot, name, last run, result (2 lines, tap for all)
//   Autopilot     every job's switch, grouped Money / Leads / Crew / Reminders / Reports, Run Autopilot now
//   Agents        picker with each agent's last report, Run agent, Tell everyone, Agents → Feed
//   Run log       folded, newest 25
// Groups fold; open/closed is saved on this phone. A group with a failed or running job opens
// itself unless Zuhayr closed it on this visit. The server refuses the same job within 2 minutes
// (1 minute per agent). One call loads it all (remote_panel); it re-checks every 30 s only while
// a job is running.
import '../styles/remote.css';
import '../styles/autopilot.css';
import '../styles/feed.css';
import '../styles/pipeline.css';
import { h } from '../lib/dom';
import { remotePreview, remoteRun, remoteRunAll, type RemoteAction, type RemoteRun } from '../lib/remote';
import { leadsTone, remoteAgent, remotePanel, setAutoBook, healthText, type Panel } from '../lib/feed';
import { JOBS, setJob, type JobKey } from '../lib/autopilot';
import { setStageTags, setSwitch } from '../lib/stagetags';
import { askAgentFeed } from '../lib/agentslink';
import { pipelineStuck } from '../lib/pipeline';
import { ask } from '../lib/ask';
import { cleanState, dryText, startClean, waitRun, type CleanState } from '../lib/leadcleanup';
import { toast } from '../lib/undo';
import { ago } from '../lib/when';
import type { Ctx } from '../modules/types';

type Group = 'data' | 'crew' | 'sales' | 'autopilot' | 'agents';
type Key = RemoteAction | 'fill' | 'cleanleads';
interface Btn { key: Key; label: string; hint: string; confirm?: 'remind' | 'nudge' }
const BUTTONS: Record<'data' | 'crew' | 'sales', Btn[]> = {
  data: [
    { key: 'sync', label: 'Sync Notion', hint: 'Shoots, leads and booking intake' },
    { key: 'leads', label: 'Sync leads', hint: 'Notion Leads only' },
    { key: 'brain', label: 'Pull brain + agent feed', hint: 'Office, agents and their reports' },
    { key: 'health', label: 'Health check', hint: 'Secrets and sync status' },
  ],
  crew: [
    { key: 'nudge', label: 'Nudge crew', hint: 'Anyone with next week empty', confirm: 'nudge' },
    { key: 'remind', label: "Remind tomorrow's shoots", hint: 'Call times in the next 48 h', confirm: 'remind' },
    { key: 'mega', label: 'Make MEGA folders', hint: 'Booked shoots in the next 60 days' },
    { key: 'fill', label: 'Fill open jobs', hint: "Opens Who's free with the unfilled shoots" },
  ],
  sales: [
    { key: 'scan', label: 'Scan for bookings', hint: 'Leads, intake, Deal Desk, messages' },
    { key: 'dealclock', label: 'Re-check deal clock', hint: 'Deposits, balances, follow-through' },
    { key: 'brief', label: 'Send 7:30 brief now', hint: 'To you only' },
    // F61 (0072): dry run, then asks with the counts.
    { key: 'cleanleads', label: 'Clean leads', hint: 'No reply in 30+ days → Lost, duplicates folded' },
  ],
};
const GROUPS: { key: Group; label: string }[] = [
  { key: 'data', label: 'Data' }, { key: 'crew', label: 'Crew' }, { key: 'sales', label: 'Sales' },
  { key: 'autopilot', label: 'Autopilot' }, { key: 'agents', label: 'Agents' },
];
// Autopilot switches by what they touch. stage_from_tags is in autopilot_switches (0059), the
// rest in autopilot_jobs; auto_book is settings.auto_book. Any job not listed goes in Reports.
const AP: { label: string; keys: string[] }[] = [
  { label: 'Money', keys: ['deal_clock', 'paid_to_notion', 'pay_status'] },
  { label: 'Leads', keys: ['intake_match', 'stalled_writes', 'followup_list', 'stage_from_tags', 'auto_book', 'lead_cleanup'] },
  { label: 'Crew', keys: ['ticket_escalation', 'recurring_shoots'] },
  // F57 (0068): reminders to Zuhayr's phone, autopilot_switches rows.
  // F67 (0079): crew pushes + the Sunday scorecard (Autopilot → Crew reminders shows what's coming).
  { label: 'Reminders', keys: ['night_before', 'unassigned_alarm', 'grey_nudge', 'call_time', 'crew_call', 'raw_nudge', 'edit_nudge', 'sunday_scorecard'] },
  { label: 'Reports', keys: ['owner_brief', 'ops_digest', 'team_last_log'] },
];
const SWITCH_NAMES: Record<string, string> = {
  stage_from_tags: 'Stage from tags', auto_book: 'Auto-book confirmed texts',
  lead_cleanup: 'Lead cleanup (nightly)',
  night_before: 'Night-before list', unassigned_alarm: 'No crew alarm', grey_nudge: 'Not confirmed nudge', call_time: 'Call time reminder',
  crew_call: 'Crew call time', raw_nudge: 'Raw upload nudge', edit_nudge: 'Edit due nudge', sunday_scorecard: 'Sunday scorecard',
};
// What each reminder does, shown until it has run once.
const SWITCH_WHAT: Record<string, string> = {
  lead_cleanup: '3:20 AM: no reply in 30+ days → Lost, duplicates folded',
  night_before: "8 PM: tomorrow's shoots and meetings, and what's missing",
  unassigned_alarm: 'Shoot within 48 h with an open ticket. Once a day, again at 24 h',
  grey_nudge: 'Bookings waiting over 12 h. 10 AM and 6 PM',
  call_time: '2 h before call time: client, address, crew',
  crew_call: '2 h before call time, to the crew on the shoot',
  raw_nudge: "11 PM if raws aren't uploaded, again 10 AM",
  edit_nudge: '10 AM the day before and on the due date',
  sunday_scorecard: 'Sunday 6 PM: your week in numbers',
};
// Sync everything: the four jobs remote_run_all() starts, with the words for the combined line.
const ALL: [RemoteAction, string][] = [['sync', 'Notion'], ['leads', 'Leads'], ['brain', 'Brain'], ['autopilot', 'Autopilot']];

const POLL_MS = 30000; // while a job is running
const QUICK_MS = 5000; // one early look right after a tap
const OPEN_KEY = 'crewhub-remote-open-v2';
const NAMES: Record<string, string> = Object.fromEntries(Object.values(BUTTONS).flat().map((b) => [b.key, b.label]));
Object.assign(NAMES, { agent: 'Run agent', tell: 'Tell everyone', autopilot: 'Run Autopilot', all: 'Sync everything' });

function savedOpen(): Set<Group> {
  try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '["data"]') as Group[]); } catch { return new Set<Group>(['data']); }
}
function saveOpen(s: Set<Group>): void { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...s])); } catch { /* private mode */ } }

type Tone = 'ok' | 'wn' | 'dg' | 'none';
const tone = (r: RemoteRun | undefined): Tone => (!r ? 'none' : r.status === 'running' ? 'wn' : r.status === 'ok' ? 'ok' : 'dg');
const WORD: Record<Tone, string> = { ok: 'Done', wn: 'Running', dg: 'Failed', none: 'Not run yet' };

/** Draw the remote into host (owner only). Safe to call again; it keeps itself current.
 *  full: the Remote screen (Home and Command show the same panel with a "Full remote" link). */
export function mountRemote(ctx: Ctx, host: HTMLElement, full = false): void {
  if (ctx.me.role !== 'owner') return;
  let st: Panel | null = null;
  let clean: CleanState | null = null; // F61 lead cleanup: last runs
  let loaded = false;
  let timer: number | undefined;
  let quick = false; // a tap just happened: look again in 5 s, not 30
  const busy = new Set<string>(); // tapped, waiting for the server
  const open = savedOpen();
  const closed = new Set<Group>(); // closed by hand on this visit: don't auto-open again
  const wide = new Set<string>(); // results tapped open
  let pick = ''; // the agent picked for Run agent

  const runs = () => st?.runs ?? {};
  const running = () => Object.values(runs()).some((r) => r?.status === 'running') || clean?.real?.status === 'running';

  async function load(): Promise<void> {
    [st, clean] = await Promise.all([remotePanel(), cleanState()]);
    if (st && st.stuck === undefined) st.stuck = await pipelineStuck(); // server before 0062
    loaded = true;
    if (!host.isConnected) return;
    draw();
    window.clearTimeout(timer);
    if (running()) timer = window.setTimeout(() => void load(), quick ? QUICK_MS : POLL_MS);
    quick = false;
  }

  /** Mark busy, run, toast an error (or ok), reload. */
  async function go(key: string, fn: () => Promise<string | null>, ok?: string): Promise<void> {
    busy.add(key);
    draw();
    const err = await fn();
    busy.delete(key);
    if (err) toast(err); else if (ok) toast(ok);
    quick = true;
    await load();
  }

  async function tap(b: Btn): Promise<void> {
    if (b.key === 'fill') { void import('./whosfree').then((m) => { m.askUnfilled(); ctx.go('free'); }); return; }
    if (b.key === 'cleanleads') { await cleanLeads(); return; }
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

  /** Clean leads: a dry run, then ask with its counts, then the real run. */
  async function cleanLeads(): Promise<void> {
    busy.add('cleanleads');
    draw();
    const s = await startClean(true);
    const r = 'error' in s ? null : await waitRun(s.id);
    busy.delete('cleanleads');
    draw();
    if ('error' in s) { toast(s.error); return; }
    if (!r) { toast('Still counting. Try again in a minute.'); return; }
    if (r.status === 'error') { toast(r.result ?? "Didn't work."); return; }
    const t = dryText(r);
    if (t.nothing) { toast(t.question); return; }
    if (!(await ask(t.question, 'Clean them', t.detail))) return;
    await go('cleanleads', async () => { const x = await startClean(false); return 'error' in x ? x.error : null; },
      'Cleaning. About 2 leads a second.');
  }

  // ------------------------------------------------------------ pieces

  const dot = (t: Tone, label?: string) => h('span', { class: `fd-dot ${t}`, ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }) });

  /** The result line: 2 lines at most; a long one opens on tap. */
  function result(id: string, text: string, muted = false): HTMLElement {
    const cls = 'rc-res2' + (muted ? ' muted' : '') + (wide.has(id) ? ' wide' : '');
    if (text.length <= 70) return h('span', { class: cls }, text);
    const b = h('button', { type: 'button', class: cls + ' rc-more', 'aria-expanded': String(wide.has(id)) }, text) as HTMLButtonElement;
    b.onclick = () => { if (wide.has(id)) wide.delete(id); else wide.add(id); draw(); };
    return b;
  }

  function row(b: Btn): HTMLElement {
    const r = b.key === 'fill' ? undefined
      : b.key === 'cleanleads' ? (clean?.real ?? undefined) as RemoteRun | undefined : runs()[b.key as RemoteAction];
    const t = tone(r);
    const off = busy.has(b.key) || r?.status === 'running';
    const when = !loaded || r?.status === 'running' ? '' : r ? ago(r.done_at ?? r.started_at) : ''; // the Run button says Running
    let text = b.hint;
    if (b.key === 'scan' && st?.proposals) text = `${st.proposals} waiting under Needs you`;
    else if (r?.result && r.status !== 'running') text = r.result;
    const runBtn = h('button', { type: 'button', class: 'btn small rc-go', disabled: off || !loaded, 'aria-label': `${b.label}${off ? ', running' : ''}`,
      onclick: (() => void tap(b)) as EventListener }, b.key === 'fill' ? 'Open' : off ? 'Running' : 'Run');
    return h('div', { class: 'rc-row' + (t === 'dg' ? ' bad' : ''), id: 'rc-row-' + b.key },
      b.key === 'fill' ? h('span', { class: 'fd-dot none rc-nodot', 'aria-hidden': 'true' }) : dot(t, WORD[t]),
      h('div', { class: 'rc-main' },
        h('div', { class: 'rc-name' }, h('b', {}, b.label), when ? h('span', { class: 'rc-when' }, when) : null),
        !loaded ? h('span', { class: 'rc-res2 skel-line' }, ' ') : result(b.key, text, !r?.result || r.status === 'running')),
      runBtn);
  }

  function sw(on: boolean, label: string, flip: () => Promise<string | null>): HTMLElement {
    const el = h('button', { type: 'button', class: 'ap-switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on),
      'aria-label': `${label}: ${on ? 'on' : 'off'}`, disabled: busy.has('sw:' + label) }, h('span', {})) as HTMLButtonElement;
    el.onclick = () => void go('sw:' + label, flip, `${label} ${on ? 'off' : 'on'}.`);
    return el;
  }

  /** One Autopilot switch row: name, "last run · result", switch on the right. */
  function swRow(key: string): HTMLElement | null {
    if (!st) return null;
    let on: boolean; let last: string | null = null; let res: string | null = null;
    let flip: () => Promise<string | null>;
    const name = SWITCH_NAMES[key] ?? JOBS[key as JobKey]?.name ?? key;
    if (key === 'auto_book') {
      on = st.auto_book; flip = () => setAutoBook(!on);
      res = on ? 'Confirmed texts go straight on the schedule, with Undo for 24 h' : 'Off: every booking arrives as Not confirmed for you to confirm';
    } else if (key === 'stage_from_tags' || key in SWITCH_WHAT) {
      const s = st.switches?.find((x) => x.key === key);
      if (!s) return null; // server before 0062 / 0068
      on = s.enabled; last = s.last_run_at; res = s.last_result ?? SWITCH_WHAT[key] ?? null;
      flip = key === 'stage_from_tags' ? () => setStageTags(!on) : () => setSwitch(key, !on);
    } else {
      const j = st.jobs.find((x) => x.key === key);
      if (!j) return null;
      on = j.enabled; last = j.last_run_at; res = j.last_result; flip = () => setJob(j.key, !on);
    }
    const line = key === 'auto_book' ? res! : last ? `${ago(last)}${res ? ' · ' + res : ''}` : SWITCH_WHAT[key] ?? 'Not run yet';
    return h('div', { class: 'rc-sw', id: 'rc-sw-' + key },
      h('div', { class: 'rc-main' }, h('b', {}, name), result('sw-' + key, line, true)),
      sw(on, name, flip));
  }

  function autopilotBody(): HTMLElement[] {
    if (!loaded) return [h('div', { class: 'skel-row' })];
    if (!st) return [];
    const listed = new Set(AP.flatMap((g) => g.keys));
    const extra = st.jobs.map((j) => j.key as string).filter((k) => !listed.has(k));
    const r = runs().autopilot;
    const t = tone(r);
    const off = busy.has('autopilot') || r?.status === 'running';
    const head = h('div', { class: 'rc-row rc-aphead' + (t === 'dg' ? ' bad' : ''), id: 'rc-row-autopilot' }, dot(t, WORD[t]),
      h('div', { class: 'rc-main' },
        h('div', { class: 'rc-name' }, h('b', {}, 'Run Autopilot now'), r && r.status !== 'running' ? h('span', { class: 'rc-when' }, ago(r.done_at ?? r.started_at)) : null),
        result('autopilot', r?.result && r.status !== 'running' ? r.result : 'Every job that is on, once', !r?.result)),
      h('button', { type: 'button', class: 'btn small rc-go', disabled: off, 'aria-label': 'Run Autopilot now',
        onclick: (() => void go('autopilot', () => remoteRun('autopilot'))) as EventListener }, off ? 'Running' : 'Run'));
    return [head, ...AP.map((g) => {
      const rows = [...g.keys, ...(g.label === 'Reports' ? extra : [])].map(swRow).filter((x): x is HTMLElement => !!x);
      return rows.length ? h('div', { class: 'rc-apgroup' }, h('h4', { class: 'rc-sub' }, g.label), ...rows) : null;
    }).filter((x): x is HTMLElement => !!x)];
  }

  function agentsBody(): HTMLElement[] {
    const list = st?.agents ?? [];
    if (!loaded) return [h('div', { class: 'skel-row' })];
    if (!st) return [];
    const feed = h('button', { type: 'button', class: 'linkbtn', onclick: (() => { askAgentFeed(); ctx.go('salesdesk'); }) as EventListener }, 'Agents → Feed');
    if (!list.length) return [h('p', { class: 'empty' }, 'No agents are on. Add one under Sales desk → Agents.'), feed];
    if (!list.some((a) => a.id === pick)) pick = list[0].id;
    const sel = h('select', { 'aria-label': 'Agent to run' }, ...list.map((a) => {
      const o = h('option', { value: a.id }, `${a.name} · ${healthText(a.last_at).replace('Last report', 'last report')}`) as HTMLOptionElement;
      o.selected = a.id === pick;
      return o;
    })) as HTMLSelectElement;
    sel.onchange = () => { pick = sel.value; draw(); };
    const cur = list.find((a) => a.id === pick)!;
    const last = st.agent_runs?.[pick];
    const all = st.agent_runs?.all;
    const run = h('button', { type: 'button', class: 'btn primary small', disabled: busy.has('agent'),
      onclick: (() => void go('agent', () => remoteAgent(pick), `Queued for ${cur.name}'s next run.`)) as EventListener }, 'Run agent');
    const tell = h('button', { type: 'button', class: 'btn small', onclick: (() => void tellSheet()) as EventListener }, 'Tell everyone');
    return [
      h('div', { class: 'rc-agent' }, dot(cur.health, healthText(cur.last_at)), sel, run),
      h('p', { class: 'rc-note' }, last ? `${last.result} ${ago(last.started_at)}.` : 'Runs at its next scheduled time. Run agent puts it first in line.'),
      h('div', { class: 'rc-acts' }, tell, feed),
      all ? h('p', { class: 'rc-note' }, `Tell everyone: ${all.result} ${ago(all.started_at)}.`) : null,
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

  /** Failed and running jobs in a group, for its header and auto-open. */
  function issues(g: Group): { bad: number; on: number } {
    const keys: string[] = g === 'autopilot' ? ['autopilot'] : g === 'agents' ? [] : BUTTONS[g].map((b) => b.key);
    const rs = keys.map((k) => runs()[k as RemoteAction]);
    return { bad: rs.filter((r) => r?.status === 'error').length, on: rs.filter((r) => r?.status === 'running').length };
  }

  function group(g: (typeof GROUPS)[number]): HTMLElement {
    const is = issues(g.key);
    const isOpen = open.has(g.key) || ((is.bad > 0 || is.on > 0) && !closed.has(g.key));
    const d = h('details', { class: 'rc-group', id: 'rc-' + g.key, open: isOpen }) as HTMLDetailsElement;
    d.addEventListener('toggle', () => {
      if (d.open) { open.add(g.key); closed.delete(g.key); } else { open.delete(g.key); closed.add(g.key); }
      saveOpen(open);
    });
    let meta: HTMLElement | null = null;
    if (is.on) meta = h('span', { class: 'chip wn' }, 'Running');
    else if (is.bad) meta = h('span', { class: 'chip dg' }, `${is.bad} failed`);
    else if (g.key === 'autopilot' && st) {
      const n = st.jobs.filter((j) => j.enabled).length + (st.switches ?? []).filter((s) => s.enabled).length + (st.auto_book ? 1 : 0);
      meta = h('span', { class: 'rc-gmeta' }, `${n} on`);
    } else if (g.key === 'agents' && st) meta = h('span', { class: 'rc-gmeta' }, `${st.agents.length} on`);
    const body: HTMLElement[] = g.key === 'autopilot' ? autopilotBody() : g.key === 'agents' ? agentsBody()
      : [h('div', { class: 'rc-rows' }, ...BUTTONS[g.key].map(row))];
    if (g.key === 'data') { const hl = healthList(); if (hl) body.push(hl); }
    d.append(h('summary', {}, h('span', { class: 'klbl' }, g.label), meta), ...body);
    return d;
  }

  /** The last Health check's sync list, under Data, for 30 minutes after it ran. */
  function healthList(): HTMLElement | null {
    const hr = runs().health;
    const sync = (hr?.detail?.sync as { source: string; last_synced: string | null; last_error: string | null }[] | undefined) ?? null;
    if (!sync || !hr?.done_at || Date.now() - Date.parse(hr.done_at) > 30 * 60e3) return null;
    return h('details', { class: 'rc-health' }, h('summary', {}, 'Sync status by source'),
      h('ul', {}, ...sync.map((s) => h('li', { class: s.last_error ? 'bad' : '' }, h('b', {}, s.source), ' ',
        s.last_error ? s.last_error : s.last_synced ? 'ok · ' + ago(s.last_synced) : 'never'))));
  }

  // ------------------------------------------------------------ top: status strip, Sync everything

  function cell(id: string, t: Tone | null, big: string, small: string, label: string, onTap: () => void, off = false): HTMLElement {
    return h('button', { type: 'button', class: 'rc-cell' + (t ? ' t-' + t : ''), id, disabled: off, 'aria-label': label, onclick: onTap as EventListener },
      h('span', { class: 'rc-big' }, t ? dot(t) : null, h('b', {}, big)), h('span', { class: 'rc-small' }, small));
  }

  function strip(): HTMLElement {
    if (!loaded) return h('div', { class: 'rc-strip' }, ...[0, 1, 2, 3].map(() => h('div', { class: 'rc-cell skel' })));
    if (!st) return h('div', { class: 'rc-fail' }, h('p', { class: 'empty' }, "Remote didn't load."),
      h('button', { type: 'button', class: 'btn', onclick: (() => { loaded = false; draw(); void load(); }) as EventListener }, 'Try again'));
    const L = st.leads;
    const at = L.synced_at ?? L.mirror_at;
    const lt: Tone = L.error && !L.setup ? 'dg' : leadsTone(at);
    const m = at ? Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000)) : null;
    const age = L.setup ? 'Setup' : m === null ? 'Never' : m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
    const lr = runs().leads;
    const syncing = busy.has('leads') || lr?.status === 'running';
    const stuck = st.stuck?.count ?? null;
    const needs = st.needs ?? st.proposals ?? 0;
    const hr = runs().health;
    const ht = tone(hr);
    const hBig = !hr ? 'Not run' : hr.status === 'running' ? 'Checking' : hr.status === 'ok' ? 'All good' : 'Needs a look';
    return h('div', { class: 'rc-strip', role: 'group', 'aria-label': 'Status' },
      cell('rc-st-leads', lt, age, syncing ? 'Leads · syncing' : L.setup ? 'Leads · share with CrewHub' : L.error ? 'Leads · last sync failed' : 'Leads · Sync now',
        `Leads updated ${age}. Sync leads now.`, () => void go('leads', () => remoteRun('leads')), syncing),
      cell('rc-st-stuck', stuck ? 'dg' : null, stuck === null ? '–' : String(stuck), 'Stuck in pipeline', `${stuck ?? 0} stuck in pipeline. Open the list.`,
        () => { void import('./pipeline').then((mm) => { mm.showStuck(); ctx.go('pipeline'); }); }),
      cell('rc-st-needs', needs ? 'wn' : null, String(needs), 'Needs you', `${needs} need you. Open Home.`, () => ctx.go('home', 'needsyou')),
      cell('rc-st-health', ht, hBig, hr && hr.status !== 'running' ? `Health · ${ago(hr.done_at ?? hr.started_at)}` : 'Health · Run check',
        `Health check: ${hBig}. Run it again.`, () => void go('health', () => remoteRun('health')), busy.has('health') || hr?.status === 'running'));
  }

  /** "Sync everything" and its one combined line: each of the four jobs' state from that tap. */
  function syncAll(): HTMLElement | null {
    if (!loaded || !st) return null;
    const all = runs().all;
    const ids = (all?.detail?.runs ?? {}) as Record<string, string>;
    const parts = all ? ALL.map(([k, word]) => {
      const r = runs()[k];
      if (!ids[k]) return `${word} ran a moment ago`;
      if (!r || r.id !== ids[k]) return `${word} started`;
      return `${word} ${r.status === 'running' ? 'running' : r.status === 'ok' ? 'done' : 'failed'}`;
    }) : [];
    const goingNow = all && ALL.some(([k]) => ids[k] && runs()[k]?.id === ids[k] && runs()[k]?.status === 'running');
    const off = busy.has('all') || !!goingNow;
    const failed = all && ALL.some(([k]) => ids[k] && runs()[k]?.id === ids[k] && runs()[k]?.status === 'error');
    return h('div', { class: 'rc-all' },
      h('button', { type: 'button', class: 'btn primary rc-allbtn', disabled: off,
        onclick: (() => void go('all', remoteRunAll)) as EventListener }, off ? 'Syncing everything' : 'Sync everything'),
      h('p', { class: 'rc-allline' + (failed ? ' bad' : '') }, all ? `${ago(all.started_at)}: ${parts.join(', ')}.` : 'Notion, leads, brain + agent feed and Autopilot in one tap.'));
  }

  function countsLine(): HTMLElement | null {
    const c = st?.counts;
    if (!c) return null;
    return h('button', { type: 'button', class: 'linkbtn rc-counts2', onclick: (() => ctx.go('salesdesk')) as EventListener },
      `${c.total ?? 0} leads · ${c.warm ?? 0} warm · ${c.contacted_week ?? 0} contacted this week · ${c.booked ?? 0} booked`);
  }

  function runLog(): HTMLElement | null {
    if (!st?.log?.length) return null;
    const word = (s: string) => (s === 'ok' ? 'Done' : s === 'running' ? 'Running' : 'Failed');
    return h('details', { class: 'rc-log rc-log2' }, h('summary', {}, `Run log (${st.log.length})`),
      h('ul', {}, ...st.log.map((x) => {
        const what = (NAMES[x.action] ?? x.action) + (x.agent && x.action === 'agent' ? ` (${x.agent})` : '');
        const res = x.result ?? word(x.status);
        return h('li', { title: `${what} · ${res}` },
          dot(x.status === 'ok' ? 'ok' : x.status === 'running' ? 'wn' : 'dg', word(x.status)),
          h('b', {}, what), h('span', { class: 'rc-lres' }, res), h('span', { class: 'rc-lwhen' }, `${ago(x.started_at)}${x.by ? ' · ' + x.by : ''}`));
      })));
  }

  function draw(): void {
    host.replaceChildren(h('section', { class: 'rc rc2' + (full ? ' full' : ''), id: 'sec-remote', 'aria-label': 'Remote control', 'aria-busy': loaded ? 'false' : 'true' },
      h('div', { class: 'rc-head' }, h('h2', { class: 'klbl' }, 'Remote'), h('span', { class: 'sp' }),
        !full ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => ctx.go('remote')) as EventListener }, 'Full remote') : null),
      strip(), syncAll(), countsLine(),
      ...(loaded && !st ? [] : GROUPS.map(group)), runLog()));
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
