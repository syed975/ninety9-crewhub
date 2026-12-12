// Remote control (0052): Zuhayr's buttons at the top of Home and Command. Each one runs a job
// now that otherwise waits for its schedule, and shows its last run and result. A button is
// off while its job runs; the server refuses the same job again within 2 minutes. Only the two
// that message people (Remind unconfirmed crew, Nudge availability) ask first, listing who.
// Two buttons only open a screen: Fill open jobs (Who's free) and Tell all agents.
import '../styles/remote.css';
import { h } from '../lib/dom';
import { remotePreview, remoteRun, remoteState, type RemoteAction, type RemoteRun, type RemoteState } from '../lib/remote';
import { askAgents, askTellEveryone } from '../lib/agentslink';
import { ask } from '../lib/ask';
import { toast } from '../lib/undo';
import { ago, clock } from '../lib/when';
import type { Ctx } from '../modules/types';

interface Btn { key: RemoteAction | 'fill' | 'agents'; label: string; hint: string; confirm?: 'remind' | 'nudge' }
const BUTTONS: Btn[] = [
  { key: 'sync', label: 'Sync Notion now', hint: 'Shoots, leads, booking intake' },
  { key: 'scan', label: 'Scan for bookings', hint: 'Leads, intake, Deal Desk, messages' },
  { key: 'mega', label: 'Make MEGA folders now', hint: 'Booked shoots, next 60 days' },
  { key: 'brain', label: 'Sync brain now', hint: 'Office, agents, Command' },
  { key: 'brief', label: 'Send my brief now', hint: 'To you only' },
  { key: 'autopilot', label: 'Run Autopilot now', hint: 'Deal clock, recurring shoots, Got it' },
  { key: 'remind', label: 'Remind unconfirmed crew', hint: 'Call times in the next 48 h', confirm: 'remind' },
  { key: 'nudge', label: 'Nudge availability', hint: 'Crew with next week empty', confirm: 'nudge' },
  { key: 'fill', label: 'Fill open jobs', hint: "Who's free, unfilled shoots" },
  { key: 'agents', label: 'Tell all agents', hint: 'One command to every agent' },
  { key: 'health', label: 'Health check', hint: 'Secrets and sync status' },
];

const POLL_MS = 3000;

/** Draw the remote into host (owner only). Safe to call again; it keeps itself current. */
export function mountRemote(ctx: Ctx, host: HTMLElement): void {
  if (ctx.me.role !== 'owner') return;
  let st: RemoteState | null = null;
  let loaded = false;
  let timer: number | undefined;
  const busy = new Set<string>(); // tapped, waiting for the server to say it started

  const running = () => Object.values(st?.runs ?? {}).some((r) => r?.status === 'running');

  async function load(): Promise<void> {
    st = await remoteState();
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
    if (b.key === 'agents') { askAgents(); askTellEveryone(); ctx.go('salesdesk'); return; }
    if (b.confirm) {
      const who = await remotePreview(b.confirm);
      if (!who) { toast("Couldn't load who gets it. Try again."); return; }
      if (!who.length) { toast(b.confirm === 'remind' ? 'Everyone has confirmed their call time.' : 'Everyone has next week set.'); return; }
      const names = who.map((w) => `${w.name.split(' ')[0]} (${w.what})`).join(', ');
      const n = new Set(who.map((w) => w.name)).size;
      if (!(await ask(b.confirm === 'remind' ? `Remind ${n} to confirm their call time?` : `Ask ${n} to set next week?`,
        `Send to ${n}`, names))) return;
    }
    busy.add(b.key);
    draw();
    const err = await remoteRun(b.key as RemoteAction);
    busy.delete(b.key);
    if (err) toast(err);
    await load();
  }

  function draw(): void {
    const grid = h('div', { class: 'rc-grid' }, ...BUTTONS.map((b) => {
      const r = b.key === 'fill' || b.key === 'agents' ? undefined : st?.runs?.[b.key as RemoteAction];
      const off = busy.has(b.key) || r?.status === 'running';
      const extra = b.key === 'scan' && st?.proposals ? `${st.proposals} waiting under Needs you` : null;
      const nav = b.key === 'fill' || b.key === 'agents';
      return h('button', { type: 'button', class: 'rc-btn' + (off ? ' on' : ''), disabled: off, 'aria-busy': off ? 'true' : 'false',
        onclick: (() => void tap(b)) as EventListener },
      h('b', { class: 'rc-label' }, b.label),
      h('span', { class: 'rc-hint' }, extra ?? b.hint),
      nav ? h('span', { class: 'rc-last muted' }, 'Opens the screen') : line(r));
    }));
    // Health check's sync status list, under the grid while it's fresh.
    const hr = st?.runs?.health;
    const sync = (hr?.detail?.sync as { source: string; last_synced: string | null; last_error: string | null }[] | undefined) ?? null;
    const health = sync && hr?.done_at && Date.now() - Date.parse(hr.done_at) < 30 * 60e3
      ? h('details', { class: 'rc-health', open: true }, h('summary', {}, 'Sync status'),
        h('ul', {}, ...sync.map((s) => h('li', { class: s.last_error ? 'bad' : '' }, h('b', {}, s.source), ' ',
          s.last_error ? s.last_error : s.last_synced ? 'ok · ' + ago(s.last_synced) : 'never'))))
      : null;
    host.replaceChildren(h('section', { class: 'rc', id: 'sec-remote', 'aria-label': 'Remote control' },
      h('div', { class: 'rc-head' }, h('h2', { class: 'klbl' }, 'Remote'), st === null && loaded ? h('span', { class: 'meta muted' }, "Didn't load. Pull down to try again.") : null),
      grid, health));
  }

  draw();
  void load();
}
