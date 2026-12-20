// Remote, the cockpit (0065, F52). Zuhayr's phone-first mission control, top to bottom:
//   Close it      hot leads (a client said yes / agreed), above everything while one is open: wake
//                 the owner chat (once per deal per hour)
//   01 Today      next shoot: time, client, address, crew, NAVIGATE
//   Health        F65: each server check green / red with since (healthcard.ts, 0077)
//   02 Agents     Run now per agent; long-press (or ⋯) for Pause / Resume / last result
//   03 Approve    every client text an agent drafted, $2,000+ quotes and monthly plans, the audits
//   04 Money      booked and collected this month against the $12K goal, who owes us
//   05 Master     PAUSE ALL (everything) / PAUSE OUTREACH (flip cover + confirm), REFRESH
//   06 Actions    Full Chat Scan … Usage Check (* reaches clients or crew: confirm first)
//   07 Command    one line to the right agent (the server's router picks, Zuhayr can change it)
//   08 Log        the last 50 presses with live state;  System  the old sync buttons, folded
//   09 Decisions  every open question, its options as buttons (the asking agent gets the answer)
//   10 Drop       paste text / attach files → the runner turns them into grey tickets on Schedule (0067)
// Order per Zuhayr 12/13 5:32 PM. Colors follow his Slate theme's accent; LEDs keep status colors.
// Every button is a 64 px pad with an LED: grey idle, blue ready, amber pulsing in progress,
// green done, red failed. A press only writes a remote_commands row; the server fires the Remote
// runner and the agents. Live state comes from Realtime, plus a 10 s re-read only while a press is
// open. One call loads the screen (cockpit_view, 0071: cockpit_panel with Booked and Today fixed).
import '../styles/cockpit.css';
import '../styles/remotefinish.css'; // F59
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { toast } from '../lib/undo';
import { ago, clock, day } from '../lib/when';
import {
  cockpitPanel, hotSeen, isOpen, macLine, mapsLink, money, onPress, openPresses, press, route,
  type AgentCard, type Card, type CmdKind, type Cockpit, type Decision, type Press,
} from '../lib/cockpit';
import type { Ctx } from '../modules/types';
import { dropSheet } from './drop';
import { healthCard } from './healthcard'; // F65
import { ckGroup, crewLinks, officeLinks } from './remotegroups'; // F68
import { weekGlance } from './glance'; // F68

type Led = 'idle' | 'ready' | 'run' | 'done' | 'fail';
const MUTE_KEY = 'crewhub-cockpit-mute';
const SEEN_KEY = 'crewhub-cockpit-hot-seen';
const POLL_MS = 10000;
const DONE_FOR_MS = 30 * 60e3; // a pad stays green this long after its press finished
const OUTREACH = ['closer', 'email', 'linkedin'];
// Mac-bound agents (scheduled tasks on Zuhayr's Mac): "Mac offline" shows on these.
const MAC_BOUND = ['closer', 'deal', 'email', 'linkedin', 'research', 'systems'];
const ACTION_SUB: Record<string, string> = {
  scan: 'Booking Scanner · all chats, 7 days', pdf: 'Printable · next 14 days', leads: 'Runs the Researcher', follow: 'Emails + Thumbtack',
  deposits: 'Polite reminders', audits: '5 per run', owes: 'Money check', callsheet: 'Posts to #shoots', brief: 'Today, from Slate', usage: 'What Slate knows',
};
// F59 (0070): answered by Slate in the same tap (no agent). Their pad shows the answer's first line.
const INSTANT = ['owes', 'pdf', 'brief', 'usage'];
const firstLine = (t: string | null | undefined) => (t ?? '').split('\n')[0];
const CARD_NAME: Record<Card['type'], string> = { client_text: 'Client text', quote: 'Quote', plan: 'Monthly plan', audit: 'Audit', task: 'Task' };

function muted(): boolean { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } }
function setMuted(on: boolean): void { try { localStorage.setItem(MUTE_KEY, on ? '1' : '0'); } catch { /* private mode */ } }
function seenHot(): Set<string> { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') as string[]); } catch { return new Set(); } }
function saveSeenHot(s: Set<string>): void { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...s].slice(-100))); } catch { /* private mode */ } }

let audio: AudioContext | null = null;
/** Short click + buzz on every press (sound off with the mute toggle). */
function click(): void {
  try { navigator.vibrate?.(18); } catch { /* not supported */ }
  if (muted()) return;
  try {
    const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!C) return;
    audio ??= new C();
    const o = audio.createOscillator(); const g = audio.createGain();
    o.type = 'square'; o.frequency.value = 1800;
    g.gain.setValueAtTime(0.05, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.04);
    o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.05);
  } catch { /* no audio */ }
}
const buzz = (p: number[]) => { try { navigator.vibrate?.(p); } catch { /* not supported */ } };

/** A sheet with one text box (Edit, Reject reason). Resolves the text, or null on Cancel. */
function textSheet(title: string, label: string, value: string, send: string, rows = 5): Promise<string | null> {
  return new Promise((resolve) => {
    let out: string | null = null;
    const box = h('textarea', { rows: String(rows), maxlength: '2000', 'aria-label': label }) as HTMLTextAreaElement;
    box.value = value;
    const ok = h('button', { type: 'button', class: 'btn primary big' }, send) as HTMLButtonElement;
    const no = h('button', { type: 'button', class: 'btn' }, 'Cancel') as HTMLButtonElement;
    const dlg = h('dialog', { class: 'sheet ask', 'aria-label': title }, h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, title), h('label', { class: 'meta muted' }, label), box,
      h('div', { class: 'stack mt10' }, ok, no))) as HTMLDialogElement;
    ok.onclick = () => { if (!box.value.trim()) { toast('Type something first.'); return; } out = box.value.trim(); dlg.close(); };
    no.onclick = () => dlg.close();
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(out); });
    document.body.append(dlg);
    dlg.showModal();
    box.focus();
  });
}

/** Draw the cockpit into host. Owner only. */
export function mountCockpit(ctx: Ctx, host: HTMLElement): void {
  let st: Cockpit | null = null;
  let loaded = false;
  let poll: number | undefined;
  let reload: number | undefined;
  const busy = new Set<string>();          // pad key → waiting for the server's answer to the press
  const args = new Map<string, [CmdKind, string, Record<string, unknown>]>(); // press id → what was sent (Retry)
  const watched = new Set<string>();       // presses made on this visit: show the result card
  let result: Press | null = null;          // the slide-up result card
  let cover: string | null = null;          // which flip cover is up
  let coverTimer: number | undefined;
  let logAll = false;
  let cmdText = '';
  let cmdAgent = 'auto';                    // 'auto' = the router's pick
  let routed: { agent: string; why: string | null } | null = null;
  let routeTimer: number | undefined;
  const hotKnown = seenHot();
  const health = healthCard(); // F65: loads itself once per visit; draw() moves the same element
  const week = weekGlance(ctx); // F68: This week at a glance, loads itself once per visit like Health

  const log = () => st?.log ?? [];
  /** The latest press for a pad (kind + target). */
  const latest = (kind: CmdKind | CmdKind[], target: string) =>
    log().find((p) => (Array.isArray(kind) ? kind.includes(p.kind) : p.kind === kind) && p.target.toLowerCase() === target.toLowerCase());

  // ------------------------------------------------------------ data

  async function load(): Promise<void> {
    const next = await cockpitPanel();
    if (next || !st) st = next;
    loaded = true;
    if (!host.isConnected) { stop(); return; }
    alarm();
    draw();
    schedulePoll();
  }
  /** Reload soon (a press finished: agents and money may have moved). */
  function soon(ms = 2500): void { window.clearTimeout(reload); reload = window.setTimeout(() => void load(), ms); }

  /** Merge a changed row into the log (Realtime, the 10 s re-read, or our own press). */
  function apply(row: Partial<Press> & { id: string }): void {
    if (!st) return;
    const i = st.log.findIndex((p) => p.id === row.id);
    const before = i >= 0 ? st.log[i] : null;
    if (i >= 0) st.log[i] = { ...st.log[i], ...row } as Press;
    else if (row.kind && row.target) st.log = [{ steps: [], result: null, error: null, session_url: null, picked_at: null, done_at: null, label: row.target, agents: null, ...row } as Press, ...st.log].slice(0, 50);
    else { soon(500); return; } // an insert from another phone without the label: reload
    const now = st.log.find((p) => p.id === row.id)!;
    if (before && isOpen(before.status) && !isOpen(now.status)) {
      if (watched.has(now.id)) { result = now; buzz(now.status === 'done' ? [30, 60, 30] : [200]); }
      soon();
    }
    if (!host.isConnected) { stop(); return; }
    draw();
    schedulePoll();
  }

  function schedulePoll(): void {
    window.clearTimeout(poll);
    const open = log().filter((p) => isOpen(p.status)).map((p) => p.id);
    if (!open.length) return;
    poll = window.setTimeout(async () => {
      const rows = await openPresses(open);
      for (const r of rows ?? []) if (r.id) apply(r as Partial<Press> & { id: string });
      if (rows !== null) schedulePoll();
    }, POLL_MS);
  }

  const unsub = onPress(apply);
  function stop(): void { unsub(); window.clearTimeout(poll); window.clearTimeout(reload); }

  /** Vibrate once for a hot lead this phone hasn't seen yet. */
  function alarm(): void {
    const fresh = (st?.hot ?? []).filter((x) => !hotKnown.has(x.key));
    if (!fresh.length) return;
    buzz([300, 120, 300, 120, 300]);
    for (const x of fresh) hotKnown.add(x.key);
    saveSeenHot(hotKnown);
  }

  // ------------------------------------------------------------ pressing

  /** Send a press. confirm: the question for a sheet first (client-facing or guarded). */
  async function go(key: string, kind: CmdKind, target: string, payload: Record<string, unknown> = {},
    confirm?: { q: string; yes: string; detail?: string }): Promise<boolean> {
    click();
    if (confirm && !(await ask(confirm.q, confirm.yes, confirm.detail))) return false;
    busy.add(key); draw();
    const r = await press(kind, target, confirm ? { ...payload, confirm: 'yes' } : payload);
    busy.delete(key);
    if ('error' in r) { toast(r.error); buzz([200]); draw(); return false; }
    args.set(r.row.id, [kind, target, payload]);
    watched.add(r.row.id);
    const row = { steps: [], label: target, ...r.row } as Partial<Press> & { id: string };
    if (!isOpen(row.status as Press['status'])) { result = row as Press; buzz([30, 60, 30]); }
    // F59: a helper press says when the helper runs (Queued · helper runs at 10:07 PM).
    else if (row.status === 'queued' && row.steps?.[0]?.startsWith('Queued')) toast(row.steps[0]);
    apply(row);
    soon(1200); // the row's label and agents from the server
    return true;
  }

  /** LED and sub line for a pad from its latest press. */
  function ledFor(p: Press | undefined, idle: string, paused = false): { led: Led; sub: string; cls: string } {
    if (p && isOpen(p.status)) {
      const step = p.steps?.length ? p.steps[p.steps.length - 1] : p.status === 'queued' ? 'Sending…' : 'Started';
      // F59: a press waiting for the helper says when it runs, not IN PROGRESS.
      if (p.status === 'queued') return { led: 'run', sub: step.startsWith('Queued') ? step : 'Sending…', cls: 'run queued' };
      return { led: 'run', sub: 'IN PROGRESS · ' + step, cls: 'run' };
    }
    if (p && p.status === 'failed' && Date.now() - Date.parse(p.done_at ?? p.created_at) < DONE_FOR_MS) return { led: 'fail', sub: 'FAILED · ' + (p.error ?? 'Tap to retry'), cls: 'fail' };
    if (p && p.status === 'done' && Date.now() - Date.parse(p.done_at ?? p.created_at) < DONE_FOR_MS) return { led: 'done', sub: 'Done · ' + ago(p.done_at ?? p.created_at), cls: 'done' };
    if (paused) return { led: 'idle', sub: 'PAUSED', cls: 'paused' };
    return { led: 'ready', sub: idle, cls: '' };
  }
  const ledEl = (l: Led) => h('span', { class: 'ck-led ' + l, 'aria-hidden': 'true' });

  /** One 64 px pad. */
  function pad(o: { id: string; name: string; led: { led: Led; sub: string; cls: string }; onTap: () => void; risky?: boolean; disabled?: boolean; label?: string }): HTMLElement {
    const b = h('button', { type: 'button', class: `ck-pad ${o.led.cls}${o.risky ? ' risky' : ''}`, id: o.id, disabled: o.disabled || busy.has(o.id),
      'aria-label': o.label ?? `${o.name}. ${o.led.sub}` },
    ledEl(busy.has(o.id) ? 'run' : o.led.led),
    h('span', { class: 'ck-pad-t' }, h('b', {}, o.name), h('span', { class: 'ck-sub' }, busy.has(o.id) ? 'Sending…' : o.led.sub))) as HTMLButtonElement;
    b.onclick = () => o.onTap();
    return b;
  }

  function panel(n: string, title: string, id: string, extra: HTMLElement | null, ...body: (HTMLElement | null)[]): HTMLElement {
    return h('section', { class: 'ck-panel', id, 'aria-labelledby': id + '-h' },
      // F68: no "01 ·" numbers; the panels sit in named groups now.
      h('div', { class: 'ck-ph' }, h('h2', { id: id + '-h', 'data-n': n }, title), extra),
      ...body);
  }

  // ------------------------------------------------------------ 01 today

  function today(): HTMLElement {
    const s = st!.next;
    if (!s) return panel('01', 'NEXT SHOOT', 'ck-today', null, h('p', { class: 'empty' }, 'No shoots on the schedule in the next 30 days.'));
    const when = s.day === new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }) ? 'Today' : day(s.day);
    return panel('01', 'NEXT SHOOT', 'ck-today', h('span', { class: 'ck-tag' }, when),
      h('div', { class: 'ck-next' },
        h('div', { class: 'ck-time' }, s.time ?? 'Time TBD'),
        h('div', { class: 'ck-nt' },
          h('b', {}, s.title),
          s.client && !s.title.toLowerCase().includes(s.client.toLowerCase()) ? h('span', {}, s.client) : null,
          h('span', { class: 'ck-addr' }, s.place ?? 'No address yet'),
          // Crew is read-only here; who shoots is decided on Schedule (Zuhayr 12/13).
          h('button', { type: 'button', class: 'linkbtn ck-crew' + (s.crew ? '' : ' none'), onclick: (() => ctx.go('schedule')) as EventListener },
            (s.crew ? 'Crew: ' + s.crew : 'No crew yet' + (s.open ? ` · ${s.open} open` : '')) + ' · Schedule'))),
      s.place
        ? h('a', { class: 'ck-big ck-nav', href: mapsLink(s.place), target: '_blank', rel: 'noopener', onclick: (() => click()) as EventListener }, 'NAVIGATE')
        : h('button', { type: 'button', class: 'ck-big ck-nav', disabled: true }, 'NO ADDRESS'));
  }

  // ------------------------------------------------------------ 02 close it

  function hot(): HTMLElement | null {
    const list = st!.hot;
    if (!list.length) return null;
    return h('section', { class: 'ck-hot', id: 'ck-hot', role: 'alert', 'aria-label': 'Hot leads' },
      ...list.map((x) => {
        const woke = x.woke_at && Date.now() - Date.parse(x.woke_at) < 3600e3;
        const p = latest('wake', x.key);
        const l = ledFor(p, woke ? 'Woken ' + ago(x.woke_at!) + ' · again in an hour' : `Wakes ${x.agent ?? 'the owner chat'} now`);
        return h('div', { class: 'ck-hot1' },
          h('div', { class: 'ck-hot-h' }, h('span', { class: 'ck-led run red', 'aria-hidden': 'true' }), h('b', {}, 'CLOSE IT')),
          h('p', { class: 'ck-hot-c' }, x.client),
          h('p', { class: 'ck-hot-w' }, `${x.why} · ${ago(x.at)}${x.agent ? ' · ' + x.agent : ''}`),
          h('div', { class: 'ck-row2' },
            pad({ id: 'ck-wake-' + x.key, name: woke ? 'WOKEN' : 'WAKE OWNER CHAT', led: l, disabled: !!woke,
              onTap: () => void go('ck-wake-' + x.key, 'wake', x.key) }),
            h('button', { type: 'button', class: 'ck-big ghost', onclick: (async () => {
              click(); const e = await hotSeen(x.key); if (e) { toast(e); return; }
              st!.hot = st!.hot.filter((y) => y.key !== x.key); draw();
            }) as EventListener }, 'Got it')));
      }));
  }

  // ------------------------------------------------------------ 03 approve

  function approve(): HTMLElement {
    const cards = st!.approve;
    const body = cards.length ? h('div', { class: 'ck-cards' }, ...cards.map(card)) : h('p', { class: 'empty' }, 'Nothing waiting on you.');
    return panel('03', 'APPROVE', 'ck-approve', cards.length ? h('span', { class: 'ck-tag warn' }, `${cards.length} waiting`) : null, body);
  }

  function card(c: Card): HTMLElement {
    const k = 'ck-card-' + c.key;
    const p = latest(['approve', 'edit', 'reject'], c.key);
    const gone = () => { st!.approve = st!.approve.filter((x) => x.key !== c.key); draw(); };
    const ok = async () => { if (await go(k, 'approve', c.key, {}, { q: approveQ(c), yes: 'Approve', detail: c.text ?? undefined })) gone(); };
    const edit = async () => {
      click();
      const t = await textSheet(c.type === 'client_text' ? 'Edit the text' : 'Change it', c.type === 'client_text' ? `To ${c.to ?? c.client ?? 'the client'}` : 'What should the agent do instead?',
        c.text ?? '', 'Send to ' + (c.agent ?? 'the agent'));
      if (t && await go(k, 'edit', c.key, { text: t })) gone();
    };
    const reject = async () => {
      click();
      const t = await textSheet('Reject', 'Why? The agent reads this.', '', 'Reject', 3);
      if (t && await go(k, 'reject', c.key, { reason: t })) gone();
    };
    return h('article', { class: 'ck-card t-' + c.type, id: k },
      h('div', { class: 'ck-card-h' }, h('span', { class: 'chip' }, CARD_NAME[c.type] ?? 'Task'),
        c.amount != null ? h('b', { class: 'ck-num' }, money(c.amount)) : null,
        h('span', { class: 'ck-from' }, c.agent ?? '')),
      h('p', { class: 'ck-card-t' }, c.title),
      c.type === 'client_text' && c.to ? h('p', { class: 'ck-to' }, 'To ' + c.to) : null,
      c.text ? h('blockquote', { class: 'ck-text' }, c.text) : null,
      c.link ? h('a', { class: 'linkbtn', href: c.link, target: '_blank', rel: 'noopener' }, 'Open') : null,
      p && p.status === 'failed' ? h('p', { class: 'ck-err' }, p.error ?? 'Failed') : null,
      h('div', { class: 'ck-acts3' },
        h('button', { type: 'button', class: 'btn primary', disabled: busy.has(k), onclick: (() => void ok()) as EventListener },
          busy.has(k) ? 'Sending…' : 'Approve'),
        h('button', { type: 'button', class: 'btn', onclick: (() => void edit()) as EventListener }, 'Edit'),
        h('button', { type: 'button', class: 'btn', onclick: (() => void reject()) as EventListener }, 'Reject')));
  }
  const approveQ = (c: Card) => c.type === 'client_text' ? `Send this to ${c.to ?? c.client ?? 'the client'}?`
    : c.type === 'audit' ? 'Approve this audit?' : `Approve ${c.title}?`;

  // ------------------------------------------------------------ 04 money

  function gauge(): HTMLElement {
    const m = st!.money;
    const max = Math.max(m.goal * 1.25, m.booked, m.collected) || 1;
    const w = (n: number) => String(Math.max(0, Math.min(100, (n / max) * 100)).toFixed(2));
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 100 14'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('class', 'ck-gauge');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Booked ${money(m.booked)}, collected ${money(m.collected)}, goal ${money(m.goal)} a month`);
    const rect = (x: string, y: number, width: string, hh: number, cls: string) => {
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', x); r.setAttribute('y', String(y)); r.setAttribute('width', width); r.setAttribute('height', String(hh)); r.setAttribute('class', cls);
      svg.append(r);
    };
    rect('0', 0, '100', 14, 'g-track');
    rect('0', 2, w(m.booked), 10, 'g-booked');
    rect('0', 4, w(m.collected), 6, 'g-coll');
    rect(String(Math.min(99.4, Number(w(m.goal)))), 0, '0.6', 14, 'g-goal');
    const owes = m.owes;
    // Stats (F58): one tap to every number behind this panel.
    return panel('04', 'MONEY', 'ck-money', h('span', { class: 'ck-tag' }, m.month, ' · ', h('button', { type: 'button', class: 'linkbtn', onclick: (() => ctx.go('stats')) as EventListener }, 'Stats')),
      h('div', { class: 'ck-nums' },
        h('div', {}, h('span', { class: 'ck-k' }, 'BOOKED'), h('b', { class: 'ck-num booked' }, money(m.booked))),
        h('div', {}, h('span', { class: 'ck-k' }, 'COLLECTED'), h('b', { class: 'ck-num coll' }, money(m.collected))),
        h('div', {}, h('span', { class: 'ck-k' }, 'GOAL'), h('b', { class: 'ck-num' }, `${money(m.goal / 1000)}K`))),
      h('p', { class: 'ck-sub ck-togo' }, m.collected >= m.goal ? 'Goal hit this month.' : `${money(m.goal - m.collected)} to go this month`),
      // 0071: what Booked is made of (retainers this month + confirmed one-off jobs this month).
      m.booked_retainers != null ? h('p', { class: 'ck-sub' }, `Retainers ${money(m.booked_retainers)} · one-off jobs ${money(m.booked_one_offs ?? 0)}`) : null,
      svg as unknown as HTMLElement,
      h('p', { class: 'ck-k ck-owes-h' }, owes.length ? `WHO OWES US · ${money(owes.reduce((a, o) => a + Number(o.owed), 0))}` : 'WHO OWES US'),
      owes.length ? h('div', { class: 'ck-owes' }, ...owes.map((o) => {
        const k = 'ck-owe-' + o.id;
        const p = latest('remind', o.id);
        const sent = o.reminded_at && Date.now() - Date.parse(o.reminded_at) < 12 * 3600e3;
        const l = ledFor(p, sent ? 'Reminded ' + ago(o.reminded_at!) : `${o.pay_status}${o.pay_due ? ' · due ' + day(o.pay_due) : ''}`);
        return h('button', { type: 'button', class: 'ck-owe ' + l.cls, id: k, disabled: busy.has(k) || !!sent,
          'aria-label': `${o.client} owes ${money(o.owed)}. ${l.sub}. Tap to send a deposit reminder.`,
          onclick: (() => void go(k, 'remind', o.id, {}, { q: `Send ${o.client} a deposit reminder?`, yes: 'Send reminder',
            detail: `${money(o.owed)} · ${o.pay_status}. A polite reminder from their owner chat, in their thread. The price stays the same.` })) as EventListener },
        ledEl(busy.has(k) ? 'run' : l.led), h('span', { class: 'ck-owe-n' }, o.client), h('b', { class: 'ck-num' }, money(o.owed)), h('span', { class: 'ck-sub' }, l.sub));
      })) : h('p', { class: 'empty' }, 'Nobody owes us right now.'));
  }

  // ------------------------------------------------------------ 05 master

  function master(): HTMLElement {
    const ag = st!.agents;
    const allPaused = ag.length > 0 && ag.every((a) => a.state === 'paused');
    const outPaused = ag.filter((a) => OUTREACH.includes(a.key)).every((a) => a.state === 'paused');
    const coverPad = (key: 'all' | 'outreach', paused: boolean, name: string, sub: string, q: string, detail: string) => {
      const id = 'ck-m-' + key;
      if (paused) {
        return pad({ id, name: 'RESUME ' + name, led: ledFor(latest('resume', key), 'Fresh run times'),
          onTap: () => void go(id, 'resume', key, {}, { q: `Resume ${name.toLowerCase()}?`, yes: 'Resume', detail: 'Each agent gets a fresh run time (one-shot times that passed would never fire).' }) });
      }
      const p = latest('pause', key);
      const l = ledFor(p, sub);
      const up = cover === key;
      const b = pad({ id, name: 'PAUSE ' + name, led: l, risky: true,
        label: up ? `Pause ${name.toLowerCase()}. Cover open, tap again to pause.` : `Pause ${name.toLowerCase()}. Tap to lift the cover.`,
        onTap: () => {
          if (!up) { click(); cover = key; window.clearTimeout(coverTimer); coverTimer = window.setTimeout(() => { cover = null; draw(); }, 5000); draw(); return; }
          cover = null;
          void go(id, 'pause', key, {}, { q, yes: 'Pause', detail });
        } });
      b.classList.add('ck-cover');
      b.dataset.cover = `PAUSE ${name} · LIFT`;
      if (up) b.classList.add('up');
      b.setAttribute('aria-expanded', String(up));
      return b;
    };
    const r = latest('refresh', 'all');
    const rl = ledFor(r, 'Agents + Mac, now');
    if (r && r.status === 'done' && rl.led === 'done') rl.sub = firstLine(r.result);
    return panel('05', 'MASTER', 'ck-master', h('span', { class: 'ck-tag danger' }, 'GUARDED'),
      h('div', { class: 'ck-grid3' },
        coverPad('all', allPaused, 'ALL', 'everything', 'Pause everything?', 'Every agent and the scanner stop until you resume.'),
        coverPad('outreach', outPaused, 'OUTREACH', 'Closer, Email, LinkedIn', 'Pause outreach?', 'The Closer, Email and LinkedIn stop messaging anyone.'),
        pad({ id: 'ck-m-refresh', name: 'REFRESH', led: rl, onTap: () => { void go('ck-m-refresh', 'refresh', 'all'); soon(300); } })));
  }

  // ------------------------------------------------------------ 06 agents

  function agentSub(a: AgentCard): { text: string; tone: string } {
    const mac = macLine(st!.mac).state === 'offline' && MAC_BOUND.includes(a.key); // stale (2 h+) counts as offline
    const bits: string[] = [];
    if (a.last_run) bits.push('Last ' + clock(a.last_run));
    if (a.next_run) bits.push('Next ' + (Date.parse(a.next_run) - Date.now() > 20 * 3600e3 ? day(a.next_run.slice(0, 10)) : clock(a.next_run)));
    if (mac) return { text: 'MAC OFFLINE' + (bits.length ? ' · ' + bits.join(' · ') : ''), tone: 'fail' };
    if (a.state === 'paused') return { text: 'PAUSED' + (a.last_run ? ' · Last ' + clock(a.last_run) : ''), tone: 'paused' };
    if (a.state === 'failed') return { text: 'FAILED · ' + (a.last_result ?? 'see last result'), tone: 'fail' };
    if (a.state === 'running') return { text: 'RUNNING' + (bits.length ? ' · ' + bits.join(' · ') : ''), tone: 'run' };
    if (bits.length) return { text: bits.join(' · '), tone: '' };
    return { text: a.report_at ? 'Reported ' + ago(a.report_at) : 'No report yet', tone: '' };
  }

  function agents(): HTMLElement {
    return panel('02', 'AGENTS', 'ck-agents', h('span', { class: 'ck-tag' }, 'hold for more'),
      h('div', { class: 'ck-grid2' }, ...st!.agents.map((a) => {
        const id = 'ck-a-' + a.key;
        const s = agentSub(a);
        const p = latest('run', a.key);
        let l = ledFor(p, s.text, a.state === 'paused');
        if (!p || !isOpen(p.status)) {
          if (s.tone === 'fail' && l.led === 'ready') l = { led: 'fail', sub: s.text, cls: 'fail' };
          if (s.tone === 'run' && l.led === 'ready') l = { led: 'run', sub: s.text, cls: 'run' };
        }
        const b = pad({ id, name: a.label, led: l, disabled: !a.id, onTap: () => void go(id, 'run', a.key) });
        // Long-press (phone) or right-click: Pause / Resume / last result.
        let t: number | undefined; let held = false;
        b.addEventListener('pointerdown', () => { held = false; t = window.setTimeout(() => { held = true; buzz([12]); void agentSheet(a); }, 550); });
        for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => window.clearTimeout(t));
        b.addEventListener('click', (e) => { if (held) { e.stopImmediatePropagation(); e.preventDefault(); held = false; } }, true);
        b.addEventListener('contextmenu', (e) => { e.preventDefault(); void agentSheet(a); });
        const more = h('button', { type: 'button', class: 'ck-more', 'aria-label': `More for ${a.label}: pause, resume, last result`,
          onclick: (() => void agentSheet(a)) as EventListener }, '⋯');
        return h('div', { class: 'ck-agent' }, b, more);
      })));
  }

  async function agentSheet(a: AgentCard): Promise<void> {
    click();
    const last = latest(['run', 'pause', 'resume'], a.key);
    const pause = h('button', { type: 'button', class: 'btn big' }, 'Pause ' + a.label) as HTMLButtonElement;
    const resume = h('button', { type: 'button', class: 'btn big' }, 'Resume ' + a.label) as HTMLButtonElement;
    const close = h('button', { type: 'button', class: 'btn' }, 'Close') as HTMLButtonElement;
    const dlg = h('dialog', { class: 'sheet ask', 'aria-label': a.label }, h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, a.label),
      h('p', { class: 'meta' }, a.last_result ? 'Last result: ' + a.last_result : 'No result reported yet.'),
      h('p', { class: 'meta muted' }, [a.last_run ? 'Last run ' + ago(a.last_run) : null, a.next_run ? 'next ' + clock(a.next_run) : null, a.state ? 'now ' + a.state : null].filter(Boolean).join(' · ') || 'No status from the runner yet.'),
      last?.session_url ? h('a', { class: 'linkbtn', href: last.session_url, target: '_blank', rel: 'noopener' }, 'Open last run') : null,
      h('div', { class: 'stack mt10' }, a.state === 'paused' ? resume : pause, close))) as HTMLDialogElement;
    pause.onclick = () => { dlg.close(); void go('ck-a-' + a.key, 'pause', a.key, {}, { q: `Pause ${a.label}?`, yes: 'Pause', detail: 'It stops until you resume it.' }); };
    resume.onclick = () => { dlg.close(); void go('ck-a-' + a.key, 'resume', a.key); };
    close.onclick = () => dlg.close();
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  // ------------------------------------------------------------ 07 actions

  function actions(): HTMLElement {
    return panel('06', 'ACTIONS', 'ck-actions', h('span', { class: 'ck-tag' }, '* asks first'),
      h('div', { class: 'ck-grid2' }, ...st!.actions.map((x) => {
        const id = 'ck-x-' + x.key;
        const p = latest('action', x.key);
        const l = ledFor(p, ACTION_SUB[x.key] ?? '');
        if (p && p.status === 'done' && INSTANT.includes(x.key) && p.result && l.led === 'done') l.sub = firstLine(p.result);
        if (x.key === 'scan' && p && p.status === 'done') l.sub = `${st!.scan_new} new on Schedule`;
        return pad({ id, name: x.label + (x.risky ? ' *' : ''), led: l, risky: x.risky,
          onTap: () => void go(id, 'action', x.key, {}, x.risky ? { q: x.label + '?', yes: 'Do it', detail: riskyText(x.key) } : undefined) });
      })),
      // Grey tickets the scan (and agents, intake) put on Schedule.
      st!.grey ? h('button', { type: 'button', class: 'linkbtn ck-grey', onclick: (() => {
        ctx.go('tickets', 'toticket'); // F62: the To-ticket inbox has every one, whatever its date
      }) as EventListener }, `${st!.grey} from texts, not tickets yet →`) : null,
      system());
  }
  const riskyText = (k: string) => k === 'follow' ? 'Sends follow-ups to leads who went quiet. This reaches clients.'
    : k === 'deposits' ? 'Messages every client who still owes a deposit. This reaches clients.'
    : "Posts tomorrow's call sheet to the crew in Slack.";

  /** The old Data / Crew / Sales sync buttons (remote_panel), folded; they load when opened. */
  let sysHost: HTMLElement | null = null;
  function system(): HTMLElement {
    const d = h('details', { class: 'ck-sys', id: 'ck-system' }) as HTMLDetailsElement;
    d.append(h('summary', {}, 'System: sync, crew and sales buttons'));
    if (sysHost) { d.open = true; d.append(sysHost); }
    d.addEventListener('toggle', () => {
      if (!d.open || sysHost) return;
      sysHost = h('div', { class: 'ck-syshost' });
      d.append(sysHost);
      void import('./remote').then((m) => m.mountRemote(ctx, sysHost!, true));
    });
    return d;
  }

  // ------------------------------------------------------------ 08 command

  function command(): HTMLElement {
    const box = h('input', { id: 'ck-cmd', type: 'text', maxlength: '2000', autocomplete: 'off', placeholder: 'e.g. Follow up with Justin about the deposit',
      'aria-describedby': 'ck-cmd-to' }) as HTMLInputElement;
    box.value = cmdText;
    const opts = [['auto', routed ? `Auto: ${routed.agent}` : 'Auto'], ...st!.agents.map((a) => [a.name, a.label])];
    const sel = h('select', { id: 'ck-cmd-agent', 'aria-label': 'Agent' }, ...opts.map(([v, t]) => {
      const o = h('option', { value: v }, t) as HTMLOptionElement; o.selected = v === cmdAgent; return o;
    })) as HTMLSelectElement;
    const to = cmdAgent !== 'auto' ? cmdAgent : routed?.agent ?? null;
    const line = h('p', { class: 'ck-sub', id: 'ck-cmd-to' },
      !cmdText.trim() ? 'Type anything. It goes to the right agent.' : `Goes to ${to ?? '…'}${cmdAgent === 'auto' && routed?.why ? ` (“${routed.why}”)` : ''}. Change it here:`);
    const p = log().find((x) => x.kind === 'command');
    const status = p && watched.has(p.id) ? ledFor(p, '') : null;
    box.addEventListener('input', () => {
      cmdText = box.value;
      window.clearTimeout(routeTimer);
      routeTimer = window.setTimeout(async () => {
        routed = cmdText.trim() ? await route(cmdText) : null;
        const sel2 = host.querySelector<HTMLSelectElement>('#ck-cmd-agent');
        const ln = host.querySelector<HTMLElement>('#ck-cmd-to');
        if (sel2) sel2.options[0].text = routed ? `Auto: ${routed.agent}` : 'Auto';
        if (ln) ln.textContent = !cmdText.trim() ? 'Type anything. It goes to the right agent.'
          : `Goes to ${cmdAgent !== 'auto' ? cmdAgent : routed?.agent ?? '…'}${cmdAgent === 'auto' && routed?.why ? ` (“${routed.why}”)` : ''}. Change it here:`;
      }, 350);
    });
    sel.onchange = () => { cmdAgent = sel.value; draw(); };
    const send = h('button', { type: 'button', class: 'ck-send', disabled: busy.has('ck-cmd') }, busy.has('ck-cmd') ? '…' : 'SEND') as HTMLButtonElement;
    const doSend = async () => {
      if (!cmdText.trim()) { toast('Type a task first.'); return; }
      if (await go('ck-cmd', 'command', cmdAgent, { text: cmdText.trim() })) { cmdText = ''; routed = null; cmdAgent = 'auto'; draw(); }
    };
    send.onclick = () => void doSend();
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void doSend(); } });
    return panel('07', 'COMMAND', 'ck-command', null,
      h('label', { for: 'ck-cmd', class: 'sr-only' }, 'Command'),
      h('div', { class: 'ck-cmdrow' }, box, send),
      h('div', { class: 'ck-cmdto' }, line, sel),
      status && p ? h('p', { class: 'ck-status ' + status.cls }, ledEl(status.led), `${p.label}: ${p.status === 'done' ? 'DONE · ' + firstLine(p.result) : status.sub}`) : null);
  }

  // ------------------------------------------------------------ 09 log

  const WORD: Record<Press['status'], string> = { queued: 'Queued', picked: 'Started', running: 'In progress', done: 'Done', failed: 'Failed' };
  const LED_OF: Record<Press['status'], Led> = { queued: 'run', picked: 'run', running: 'run', done: 'done', failed: 'fail' };
  function activity(): HTMLElement {
    const rows = logAll ? log() : log().slice(0, 8);
    return panel('08', 'LOG', 'ck-log', h('span', { class: 'ck-tag' }, `${log().length} of 50`),
      rows.length ? h('ul', { class: 'ck-log' }, ...rows.map((p) => h('li', { class: 'ck-l ' + p.status },
        ledEl(LED_OF[p.status]),
        h('div', { class: 'ck-l-m' },
          h('div', { class: 'ck-l-t' }, h('b', {}, p.label), h('span', { class: 'ck-when' }, ago(p.created_at))),
          h('span', { class: 'ck-sub' }, p.status === 'queued' && p.steps?.[0]?.startsWith('Queued') ? p.steps[0] : `${WORD[p.status]}${p.status === 'failed' && p.error ? ' · ' + p.error : p.status === 'done' && p.result ? ' · ' + firstLine(p.result)
            : p.steps?.length ? ' · ' + p.steps[p.steps.length - 1] : ''}`),
          p.session_url ? h('a', { class: 'linkbtn ck-run', href: p.session_url, target: '_blank', rel: 'noopener' }, 'Open run') : null))))
        : h('p', { class: 'empty' }, 'No presses yet.'),
      log().length > 8 ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => { logAll = !logAll; draw(); }) as EventListener },
        logAll ? 'Show fewer' : `Show all ${log().length}`) : null);
  }

  // ------------------------------------------------------------ 10 decisions

  function decisions(): HTMLElement {
    const list = st!.decisions;
    return panel('09', 'DECISIONS', 'ck-decisions', list.length ? h('span', { class: 'ck-tag warn' }, `${list.length} open`) : null,
      list.length ? h('div', { class: 'ck-cards' }, ...list.map(decision)) : h('p', { class: 'empty' }, 'No open questions.'));
  }

  function decision(d: Decision): HTMLElement {
    const k = 'ck-d-' + d.key;
    const gone = () => { st!.decisions = st!.decisions.filter((x) => x.key !== d.key); draw(); };
    const pick = async (choice: string) => { if (await go(k, 'decide', d.key, { choice })) { toast(`Sent to ${d.agent ?? 'the chat'}: ${choice}`); gone(); } };
    const other = async () => { click(); const t = await textSheet(d.question, 'Your answer. The chat that asked gets it.', '', 'Send', 3); if (t) void pick(t); };
    return h('article', { class: 'ck-card ck-dec', id: k },
      h('div', { class: 'ck-card-h' }, h('span', { class: 'chip' }, d.source === 'agent' ? 'Agent' : d.source === 'handoff' ? 'Handoff' : d.source === 'crewhub' ? 'Needs you' : 'Decision'),
        h('span', { class: 'ck-from' }, d.agent ?? '')),
      h('p', { class: 'ck-card-t' }, d.question),
      d.detail ? h('p', { class: 'ck-sub' }, d.detail) : null,
      d.link ? h('a', { class: 'linkbtn', href: d.link, target: '_blank', rel: 'noopener' }, 'Open') : null,
      h('div', { class: 'ck-opts' },
        ...d.options.map((o) => h('button', { type: 'button', class: 'btn', disabled: busy.has(k), onclick: (() => { click(); void pick(o); }) as EventListener }, o)),
        h('button', { type: 'button', class: 'btn ghost', disabled: busy.has(k), onclick: (() => void other()) as EventListener }, 'Other…')));
  }

  // ------------------------------------------------------------ 10 drop (0067)

  function drop(): HTMLElement {
    const p = latest('drop', 'runner');
    const k = 'ck-drop';
    return panel('10', 'DROP', 'ck-drop-p', h('span', { class: 'ck-tag' }, 'to Schedule'),
      h('p', { class: 'ck-sub' }, 'Paste a chat or attach screenshots, PDF, CSV or a calendar file. Bookings, retainers and meetings in it show up on the Schedule as Not confirmed.'),
      h('div', { class: 'ck-grid1' }, pad({ id: k, name: 'DROP', led: ledFor(p, 'Text or files'), onTap: () => {
        click();
        dropSheet((row) => { watched.add(row.id); apply({ steps: [], label: 'Drop', ...row } as Partial<Press> & { id: string }); soon(1200); });
      } })),
      p && p.status === 'done' && p.result ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => ctx.go('schedule')) as EventListener }, p.result + ' · Schedule') : null);
  }

  // ------------------------------------------------------------ result card

  function resultCard(): HTMLElement | null {
    const r = result;
    if (!r) return null;
    const ok = r.status === 'done';
    const again = args.get(r.id);
    return h('div', { class: 'ck-result ' + (ok ? 'ok' : 'bad'), role: 'status' },
      h('div', { class: 'ck-result-h' }, h('span', {}, `${ok ? 'DONE' : 'FAILED'} · ${r.label.toUpperCase()}`),
        h('button', { type: 'button', class: 'ck-x', 'aria-label': 'Close result', onclick: (() => { result = null; draw(); }) as EventListener }, '×')),
      // F59: an answer is one line per item; the first is the summary.
      ...(ok ? (r.result ?? 'Done.').split('\n') : [r.error ?? 'It did not work.']).slice(0, 12)
        .map((line, i) => h('p', { class: i === 0 ? 'ck-res1' : 'ck-resl' }, line)),
      ...(r.steps ?? []).filter((s) => s !== 'Answered from Slate').slice(-3).map((s) => h('p', { class: 'ck-sub' }, s)),
      h('div', { class: 'ck-row2' },
        ok && r.link ? h('a', { class: 'btn small primary', href: r.link, target: '_blank', rel: 'noopener' }, 'Open schedule') : null,
        r.session_url ? h('a', { class: 'btn small', href: r.session_url, target: '_blank', rel: 'noopener' }, 'Open run') : null,
        !ok && again ? h('button', { type: 'button', class: 'btn small primary', onclick: (() => {
          result = null; const [k, t, pl] = again; void go('ck-retry', k, t, pl);
        }) as EventListener }, 'Retry') : null));
  }

  // ------------------------------------------------------------ frame

  function head(): HTMLElement {
    const ag = st?.agents ?? [];
    const on = ag.filter((a) => a.state !== 'paused').length;
    const running = log().filter((p) => isOpen(p.status)).length;
    const mac = macLine(st?.mac); // F59: online / offline with the time / not seen yet
    const tile = (k: string, v: string, tone: string, label: string) =>
      h('div', { class: 'ck-tile ' + tone, role: 'group', 'aria-label': label }, h('span', { class: 'ck-k' }, k), h('b', { class: 'ck-num' }, v));
    const mute = h('button', { type: 'button', class: 'ck-mute', 'aria-pressed': String(muted()), 'aria-label': muted() ? 'Click sound off. Turn on.' : 'Click sound on. Turn off.' },
      muted() ? 'MUTE' : 'SND') as HTMLButtonElement;
    mute.onclick = () => { setMuted(!muted()); click(); draw(); };
    return h('header', { class: 'ck-head' },
      h('div', { class: 'ck-head1' },
        h('div', {}, h('span', { class: 'ck-k' }, 'NINETY9 // MISSION CONTROL'), h('h1', {}, 'REMOTE')),
        // F62: the Tickets screen, one tap.
        h('button', { type: 'button', class: 'ck-mute', onclick: (() => { click(); ctx.go('tickets'); }) as EventListener }, 'TICKETS'),
        mute),
      h('div', { class: 'ck-tiles' },
        tile('AGENTS', loaded && st ? `${on}/${ag.length} ON` : '–', on === ag.length ? 'ok' : 'warn', `${on} of ${ag.length} agents on`),
        tile('MAC', !loaded || !st ? '–' : mac.state === 'online' ? 'ONLINE' : mac.state === 'offline' ? 'OFFLINE' : 'NOT SEEN', mac.state === 'online' ? 'ok' : mac.state === 'offline' ? 'bad' : '', mac.text),
        tile('RUNNING', String(running), running ? 'warn' : '', `${running} running`)),
      loaded && st ? h('p', { class: 'ck-sub ck-macline ' + mac.state }, mac.text) : null);
  }

  // F68: the panels in folding groups, most used first (remotegroups.ts). Hot leads stay on top.
  function groups(): HTMLElement[] {
    const nApprove = st!.approve.length + st!.decisions.length;
    const ag = st!.agents;
    const on = ag.filter((a) => a.state !== 'paused').length;
    const red = !!health.querySelector('.ck-tag.danger');
    const owes = st!.money.owes.length;
    return [
      ckGroup('schedule', 'Schedule', null, '', [today(), drop()]),
      ckGroup('sales', 'Sales', nApprove ? `${nApprove} waiting` : null, nApprove ? 'warn' : '', [approve(), decisions()]),
      ckGroup('money', 'Money', owes ? `${owes} owe us` : null, '', [gauge()]),
      ckGroup('agents', 'Agents', `${on}/${ag.length} on`, on === ag.length ? '' : 'warn', [agents(), command(), actions(), master(), activity()]),
      ckGroup('crew', 'Crew', null, '', [crewLinks(ctx)]),
      ckGroup('health', 'Health', red ? 'Broken' : null, red ? 'danger' : '', [health], red),
      ckGroup('office', 'Office', null, '', [officeLinks(ctx)]),
    ];
  }

  function draw(): void {
    // Keep focus in the command box across redraws.
    const typing = document.activeElement?.id === 'ck-cmd';
    const pos = typing ? (document.activeElement as HTMLInputElement).selectionStart : null;
    let body: (HTMLElement | null)[];
    if (!loaded) body = [h('div', { class: 'ck-panel skel' }), h('div', { class: 'ck-panel skel' }), h('div', { class: 'ck-panel skel tall' })];
    else if (!st) body = [h('div', { class: 'ck-panel' }, h('p', { class: 'empty' }, "Remote didn't load."),
      h('button', { type: 'button', class: 'btn', onclick: (() => { loaded = false; draw(); void load(); }) as EventListener }, 'Try again'))];
    else body = [hot(), week, ...groups()];
    host.replaceChildren(h('div', { class: 'ck', id: 'sec-remote', 'aria-busy': loaded ? 'false' : 'true' }, head(), h('div', { class: 'ck-body' }, ...body), resultCard()));
    if (typing) { const b = host.querySelector<HTMLInputElement>('#ck-cmd'); b?.focus(); if (b && pos != null) b.setSelectionRange(pos, pos); }
  }

  draw();
  void load();
}

/** Office → Remote (the module 'remote'). */
export async function cockpitScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role !== 'owner') return h('p', { class: 'empty' }, 'Remote is for Zuhayr.');
  const host = h('div', { class: 'cockpit-screen' });
  mountCockpit(ctx, host);
  return host;
}
