// The Agents board (F70, 0082). Zuhayr sees it in Remote → Agents (cockpit.ts mounts it); Huzaifa
// has it as its own tab (module 'agents', counts only unless partner_money). Top to bottom:
//   Value this month   per agent, ranked: $ booked / collected (owner), found → replied → meetings → won
//   Done               wins today and this week across agents ("42 emails sent · 6 replies · ...")
//   Board              Running · Waiting on you · Up next · Done today · Failed / Stuck. Columns
//                      scroll sideways on a phone (sticky header with the count); a laptop shows all 5.
//   Agent sheet        tap a card: what happened (timeline, newest first, today + 7 days), wins, a
//                      7-day chart, next run, Run now / Pause / Resume (owner, the cockpit presses).
// Agent asks are answered in Needs you (one place); the board counts them and links there.
// Live: Realtime on agent_runs / agent_wins, plus a re-read every minute while open (ages, Stuck).
import { decidedFeed } from './focus';
import { loadFocus, savedFocus, type Decided } from '../lib/focus';
import '../styles/cockpit.css'; // the ck-panel frame, for Huzaifa's tab (Zuhayr's Remote has it already)
import '../styles/agentboard.css';
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { toast } from '../lib/undo';
import { ago, clock, day } from '../lib/when';
import { onChanges } from '../lib/data';
import { press } from '../lib/cockpit';
import { askAgentFeed } from '../lib/agentslink';
import {
  boardLine, columnOf, countsLine, fetchBoard, fetchDetail, scheduled, total, usualHint,
  type Board, type BoardAgent, type Col, type Detail, type Value,
} from '../lib/agentboard';
import type { Ctx } from '../modules/types';

const COLS: { key: Col; label: string; empty: string }[] = [
  { key: 'running', label: 'Running', empty: 'Nothing running.' },
  { key: 'waiting', label: 'Waiting on you', empty: 'No questions.' },
  { key: 'next', label: 'Up next', empty: 'Nothing scheduled.' },
  { key: 'done', label: 'Done today', empty: 'Nothing finished yet today.' },
  { key: 'failed', label: 'Failed / Stuck', empty: 'Nothing broken.' },
];
const RELOAD_MS = 60000;
const money = (n: number | undefined) => '$' + Math.round(n ?? 0).toLocaleString('en-US');
const STATE_WORD: Record<string, string> = { running: 'Running', waiting: 'Waiting on you', done: 'Done', failed: 'Failed', idle: 'Idle', stuck: 'Stuck' };

/** When next: "3:00 PM" today, "Mon 12/21" later. */
function nextWhen(iso: string): string {
  const ymd = new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  return ymd === today ? clock(iso) : `${day(ymd)} ${clock(iso)}`;
}

/** Progress bar (SVG: no style attributes under the CSP). */
function bar(done: number, of: number, label: string): HTMLElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 6'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('class', 'ab-bar');
  svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label);
  const r = (w: number, cls: string) => { const e = document.createElementNS(ns, 'rect'); e.setAttribute('x', '0'); e.setAttribute('y', '0'); e.setAttribute('height', '6'); e.setAttribute('width', String(w)); e.setAttribute('class', cls); svg.append(e); };
  r(100, 'ab-track'); r(of ? Math.max(2, Math.min(100, (done / of) * 100)) : 0, 'ab-fill');
  return svg as unknown as HTMLElement;
}

/** Last 7 days of wins as bars, labelled. */
function chart(days: { day: string; n: number }[]): HTMLElement {
  const ns = 'http://www.w3.org/2000/svg';
  const max = Math.max(1, ...days.map((d) => d.n));
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${days.length * 20} 66`); svg.setAttribute('class', 'ab-chart'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Wins per day, last 7 days: ' + days.map((d) => `${day(d.day)} ${d.n}`).join(', '));
  days.forEach((d, i) => {
    const hgt = d.n ? Math.max(2, (d.n / max) * 38) : 1;
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', String(i * 20 + 3)); rect.setAttribute('y', String(52 - hgt)); rect.setAttribute('width', '14'); rect.setAttribute('height', String(hgt));
    rect.setAttribute('rx', '2'); rect.setAttribute('class', d.n ? 'ab-col' : 'ab-col zero');
    const n = document.createElementNS(ns, 'text');
    n.setAttribute('x', String(i * 20 + 10)); n.setAttribute('y', String(49 - hgt)); n.setAttribute('class', 'ab-n'); n.textContent = d.n ? String(d.n) : '';
    const lb = document.createElementNS(ns, 'text');
    lb.setAttribute('x', String(i * 20 + 10)); lb.setAttribute('y', '63'); lb.setAttribute('class', 'ab-d');
    lb.textContent = new Date(d.day + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'narrow' });
    svg.append(rect, n, lb);
  });
  return svg as unknown as HTMLElement;
}

/** "3 found · 1 replied · 0 meetings · 0 won" */
const funnel = (v: Value) => `${v.found} found · ${v.replied} replied · ${v.meetings} ${v.meetings === 1 ? 'meeting' : 'meetings'} · ${v.won} won`;

export interface BoardHandle { el: HTMLElement; line: () => string | null; reload: () => void }

/** The board, filling itself. onLine: called with the header line after each load (cockpit tile). */
export function mountBoard(ctx: Ctx, onLine?: (line: string) => void): BoardHandle {
  const owner = ctx.me.role === 'owner';
  let b: Board | null = null;
  let loaded = false;
  let timer: number | undefined;
  let debounce: number | undefined;
  const busy = new Set<string>();
  const el = h('section', { class: 'ck-panel ab', id: 'ck-agents', 'aria-labelledby': 'ck-agents-h', 'aria-busy': 'true' });

  const counts = () => {
    const ag = b?.agents ?? [];
    return {
      running: ag.filter((a) => !a.paused && a.state === 'running').length,
      failed: ag.filter((a) => !a.paused && (a.state === 'failed' || a.state === 'stuck')).length,
      needs: b?.needs ?? 0,
    };
  };
  const line = () => (b ? boardLine(counts().running, counts().needs, counts().failed) : null);

  // F72: "Decided by agents" (home_focus(), 0086), info only, under the board's wins.
  let decided: Decided[] | null | undefined = savedFocus()?.decided;
  async function load(): Promise<void> {
    void loadFocus().then((f) => { decided = f ? f.decided : decided ?? null; if (loaded && el.isConnected) draw(); });
    const next = await fetchBoard();
    if (next || !b) b = next;
    loaded = true;
    if (!el.isConnected && unsub) { stop(); }
    draw();
    const l = line();
    if (l && onLine) onLine(l);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { if (el.isConnected) void load(); else stop(); }, RELOAD_MS);
  }
  const unsub: (() => void) | null = onChanges(['agent_runs', 'agent_wins'], () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => { if (el.isConnected) void load(); else stop(); }, 1200);
  });
  function stop(): void { unsub?.(); window.clearTimeout(timer); window.clearTimeout(debounce); }

  // ------------------------------------------------------------ presses (owner)

  async function go(a: BoardAgent, kind: 'run' | 'pause' | 'resume'): Promise<void> {
    if (kind === 'pause' && !(await ask(`Pause ${a.label}?`, 'Pause', 'It stops until you resume it.'))) return;
    busy.add(a.id); draw();
    const r = await press(kind, a.name, kind === 'pause' ? { confirm: 'yes' } : {});
    busy.delete(a.id); draw();
    if ('error' in r) { toast(r.error); return; }
    toast(kind === 'run' ? `${a.label}: queued to run.` : kind === 'pause' ? `${a.label} paused.` : `${a.label} resumed.`);
  }

  // ------------------------------------------------------------ pieces

  function valueList(): HTMLElement | null {
    if (!b) return null;
    const rows = b.agents.filter((a) => a.value.month.found || a.value.month.won || (a.value.month.booked ?? 0) || (a.value.month.collected ?? 0));
    const body = rows.length
      ? h('ol', { class: 'ab-value' }, ...rows.map((a) => {
        const m = a.value.month;
        return h('li', {},
          h('button', { type: 'button', class: 'ab-vrow', onclick: (() => void sheet(a)) as EventListener, 'aria-label': `${a.label} this month. Open.` },
            h('b', { class: 'ab-vname' }, a.label),
            b!.money ? h('span', { class: 'ab-vmoney' }, `${money(m.booked)} booked · ${money(m.collected)} collected`) : null,
            h('span', { class: 'ab-vfun' }, funnel(m))));
      }))
      : h('p', { class: 'empty' }, 'No leads or deals tied to an agent this month yet.');
    return h('div', { class: 'ab-block', id: 'ab-value' }, h('h3', { class: 'ab-h3' }, 'Value this month'), body);
  }

  function doneBlock(): HTMLElement | null {
    if (!b) return null;
    const t = countsLine(b.totals.today);
    const w = countsLine(b.totals.week);
    return h('div', { class: 'ab-block', id: 'ab-done' }, h('h3', { class: 'ab-h3' }, 'Done'),
      h('p', { class: 'ab-tot' }, h('span', { class: 'ab-k' }, 'Today'), h('b', {}, t ?? 'Nothing yet')),
      h('p', { class: 'ab-tot' }, h('span', { class: 'ab-k' }, 'This week'), h('b', {}, w ?? 'Nothing yet')));
  }

  function card(a: BoardAgent, col: Col): HTMLElement {
    const todayN = total(a.today);
    const todayLine = countsLine(a.today, true);
    const hint = usualHint(todayN, a.avg7);
    const prog = a.total ? `${a.done ?? 0} of ${a.total}` : null;
    const parts: (HTMLElement | null)[] = [];
    if (col === 'running' || col === 'waiting') {
      parts.push(h('p', { class: 'ab-step' }, a.step ?? 'Working'));
      if (a.total) parts.push(bar(a.done ?? 0, a.total, `${prog} done`), h('p', { class: 'ab-meta' }, `${prog}${a.queue ? ` · ${a.queue} in its queue` : ''}`));
      else if (a.queue) parts.push(h('p', { class: 'ab-meta' }, `${a.queue} in its queue`));
      if (a.updated_at) parts.push(h('p', { class: 'ab-meta' }, `Updated ${ago(a.updated_at).toLowerCase()}`));
    }
    if (col === 'waiting') {
      parts.push(h('p', { class: 'ab-needs' }, a.needs ?? 'Needs you'));
      if (owner) parts.push(h('button', { type: 'button', class: 'btn small primary ab-answer', onclick: ((e: Event) => { e.stopPropagation(); ctx.go('home', 'needsyou'); }) as EventListener }, 'Answer'));
    }
    const idle = col === 'next' && !a.paused && !scheduled(a);
    if (col === 'next') {
      parts.push(h('p', { class: 'ab-step' }, a.paused ? 'Paused' : idle ? 'Not scheduled' : `Next ${nextWhen(a.next_run!)}`));
      if (idle) parts.push(h('p', { class: 'ab-meta' }, a.updated_at ? `Last report ${ago(a.updated_at).toLowerCase()}` : 'Never reported'));
      if (a.queue) parts.push(h('p', { class: 'ab-meta' }, `${a.queue} in its queue`));
    }
    if (col === 'done') {
      parts.push(h('p', { class: 'ab-step' }, a.step ?? a.last_result ?? 'Done'));
      if (a.next_run) parts.push(h('p', { class: 'ab-meta' }, `Next ${nextWhen(a.next_run)}`));
    }
    if (col === 'failed') {
      parts.push(h('p', { class: 'ab-err' }, a.state === 'stuck' ? `Stuck: no update for ${ago(a.updated_at!).toLowerCase().replace(' ago', '')}${a.step ? ` · ${a.step}` : ''}` : a.error ?? a.step ?? 'Failed'));
      if (owner) parts.push(h('button', { type: 'button', class: 'btn small ab-again', disabled: busy.has(a.id),
        onclick: ((e: Event) => { e.stopPropagation(); void go(a, 'run'); }) as EventListener }, busy.has(a.id) ? 'Sending' : 'Run again'));
    }
    if (todayLine) parts.push(h('p', { class: 'ab-wins' }, `Today: ${todayLine}`));
    if (hint) parts.push(h('p', { class: 'ab-meta' }, hint));
    if (a.asks && col !== 'waiting') parts.push(h('p', { class: 'ab-meta warn' }, `${a.asks} question${a.asks === 1 ? '' : 's'} in Needs you`));
    return h('article', { class: 'ab-card c-' + col + (idle ? ' off' : ''), id: 'ab-a-' + a.key, tabindex: '0', role: 'button', 'aria-label': `${a.label}. ${COLS.find((c) => c.key === col)!.label}. Open details.`,
      onclick: (() => void sheet(a)) as EventListener,
      onkeydown: ((e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void sheet(a); } }) as EventListener },
    h('div', { class: 'ab-ch' }, h('span', { class: 'ab-dot ' + (idle ? 'off' : col), 'aria-hidden': 'true' }), h('b', {}, a.label)), ...parts);
  }

  function boardCols(): HTMLElement {
    const by = new Map<Col, BoardAgent[]>(COLS.map((c) => [c.key, []]));
    for (const a of b!.agents) by.get(columnOf(a, b!.today))!.push(a);
    // Up next: scheduled agents first (soonest on top), then paused, then the grey "Not scheduled".
    const rank = (a: BoardAgent) => (scheduled(a) ? 0 : a.paused ? 1 : 2);
    by.get('next')!.sort((x, y) => rank(x) - rank(y) || (rank(x) === 0 ? Date.parse(x.next_run!) - Date.parse(y.next_run!) : 0));
    return h('div', { class: 'ab-board', role: 'list', 'aria-label': 'Agents by state' }, ...COLS.map((c) => {
      const list = by.get(c.key)!;
      return h('div', { class: 'ab-colm', role: 'listitem', id: 'ab-col-' + c.key },
        h('h3', { class: 'ab-colh' }, c.label, h('span', { class: 'ab-n' + (list.length && (c.key === 'failed' || c.key === 'waiting') ? ' hot' : '') }, String(list.length))),
        list.length ? h('div', { class: 'ab-cards' }, ...list.map((a) => card(a, c.key))) : h('p', { class: 'ab-empty' }, c.empty));
    }));
  }

  // ------------------------------------------------------------ the sheet

  async function sheet(a: BoardAgent): Promise<void> {
    const body = h('div', { class: 'ab-sheetbody', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
    const close = h('button', { type: 'button', class: 'btn' }, 'Close') as HTMLButtonElement;
    const acts: HTMLElement[] = [];
    if (owner) {
      acts.push(h('button', { type: 'button', class: 'btn primary', onclick: (() => { dlg.close(); void go(a, 'run'); }) as EventListener }, 'Run now'));
      acts.push(a.paused
        ? h('button', { type: 'button', class: 'btn', onclick: (() => { dlg.close(); void go(a, 'resume'); }) as EventListener }, 'Resume')
        : h('button', { type: 'button', class: 'btn', onclick: (() => { dlg.close(); void go(a, 'pause'); }) as EventListener }, 'Pause'));
    }
    const v = a.value;
    const dlg = h('dialog', { class: 'sheet ab-sheet', 'aria-label': a.label }, h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }),
      h('p', { class: 'ask-q' }, a.label),
      h('p', { class: 'meta' }, [a.paused ? 'Paused' : a.state ? STATE_WORD[a.state] : 'No report yet', a.next_run ? `next ${nextWhen(a.next_run)}` : null].filter(Boolean).join(' · ')),
      h('div', { class: 'ab-vgrid' }, ...(['week', 'month', 'all'] as const).map((k) => h('div', { class: 'ab-vcell' },
        h('span', { class: 'ab-k' }, k === 'week' ? 'This week' : k === 'month' ? 'This month' : 'All time'),
        b?.money ? h('b', {}, money(v[k].booked)) : null,
        b?.money ? h('span', { class: 'ab-meta' }, `${money(v[k].collected)} collected`) : null,
        h('span', { class: 'ab-meta' }, funnel(v[k]))))),
      body,
      h('div', { class: 'ab-acts' }, ...acts, close))) as HTMLDialogElement;
    close.onclick = () => dlg.close();
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    const d = await fetchDetail(a.id);
    body.removeAttribute('aria-busy');
    body.replaceChildren(...(d ? detail(d) : [h('p', { class: 'empty' }, "Didn't load. Close and try again.")]));
  }

  function detail(d: Detail): HTMLElement[] {
    type Ev = { at: string; text: string; cls: string };
    const evs: Ev[] = [];
    for (const r of d.runs) {
      for (const e of r.log) {
        const prog = e.total ? ` (${e.done ?? 0} of ${e.total})` : '';
        if (e.state === 'failed') evs.push({ at: e.at, text: `Failed: ${e.error ?? e.step ?? 'no reason given'}`, cls: 'bad' });
        else if (e.needs) evs.push({ at: e.at, text: `Asked: ${e.needs}`, cls: 'ask' });
        else evs.push({ at: e.at, text: (e.step ?? STATE_WORD[e.state]) + prog, cls: e.state === 'done' ? 'ok' : '' });
      }
      if (r.state === 'stuck') evs.push({ at: r.updated_at, text: 'Stuck: no update for 45+ minutes', cls: 'bad' });
    }
    for (const w of d.wins) evs.push({ at: w.at, text: w.label || countsLine({ [w.kind]: w.count }) || 'Win', cls: 'win' });
    evs.sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
    const today = d.today;
    const ymd = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
    const tl = evs.slice(0, 80).map((e) => h('li', { class: 'ab-ev ' + e.cls },
      h('span', { class: 'ab-evt' }, ymd(e.at) === today ? clock(e.at) : `${day(ymd(e.at))} ${clock(e.at)}`), h('span', {}, e.text)));
    return [
      h('h4', { class: 'ab-h3' }, 'Last 7 days'), chart(d.per_day),
      h('h4', { class: 'ab-h3' }, 'What happened'),
      tl.length ? h('ol', { class: 'ab-tl' }, ...tl) : h('p', { class: 'empty' }, 'Nothing reported in the last 7 days.'),
    ];
  }

  // ------------------------------------------------------------ frame

  function draw(): void {
    const head = h('div', { class: 'ck-ph' }, h('h2', { id: 'ck-agents-h' }, 'AGENTS'),
      loaded && b ? h('span', { class: 'ck-tag' + (counts().failed ? ' danger' : counts().needs ? ' warn' : '') }, line()) : null);
    el.setAttribute('aria-busy', loaded ? 'false' : 'true');
    if (!loaded) { el.replaceChildren(head, h('div', { class: 'ab-skel' }, h('div', {}), h('div', {}), h('div', {}))); return; }
    if (!b) {
      el.replaceChildren(head, h('p', { class: 'empty' }, "Agents didn't load."),
        h('button', { type: 'button', class: 'btn', onclick: (() => { loaded = false; draw(); void load(); }) as EventListener }, 'Try again'));
      return;
    }
    const links = h('div', { class: 'ab-links' },
      // F72: agent questions are answered on Remote → Sales → Decisions now, not on Home.
      b.needs && owner ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => toDecisions(ctx)) as EventListener }, `${b.needs} question${b.needs === 1 ? '' : 's'} in Decisions`) : null,
      owner ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => { askAgentFeed(); ctx.go('salesdesk'); }) as EventListener }, 'Feed') : null);
    const parts: (HTMLElement | null)[] = [head,
      ...(b.reported ? [valueList(), doneBlock()] : [h('p', { class: 'empty ab-none' }, 'No agent has reported yet. They report here as they run.')]),
      h('div', { class: 'ab-decided' }, decidedFeed(decided, 5, 'ab-decided')),
      b.agents.length ? boardCols() : null,
      links.childNodes.length ? links : null];
    el.replaceChildren(...parts.filter((x): x is HTMLElement => !!x));
  }

  draw();
  void load();
  return { el, line, reload: () => void load() };
}

/** Remote → Sales opened and scrolled to Decisions (on Remote already, or after opening it). */
function toDecisions(ctx: Ctx): void {
  const show = () => {
    const g = document.getElementById('ck-g-sales') as HTMLDetailsElement | null;
    if (!g) return false;
    g.open = true;
    (document.getElementById('ck-decisions') ?? g).scrollIntoView({ block: 'start', behavior: 'smooth' });
    return true;
  };
  if (show()) return;
  ctx.go('remote');
  let n = 0;
  const t = setInterval(() => { if (show() || ++n > 60) clearInterval(t); }, 100);
}

/** Huzaifa's Agents tab (module 'agents'). Zuhayr's board is in Remote → Agents. */
export function agentsScreen(ctx: Ctx): HTMLElement {
  if (ctx.me.role === 'crew') return h('p', { class: 'empty' }, 'Agents is for Zuhayr and Huzaifa.');
  return h('div', { class: 'ab-screen' }, mountBoard(ctx).el);
}
