// Assign ▾ (0052): on every shoot or ticket row Zuhayr sees. Tapping opens a dropdown under the
// row with the job's parts (shoot, edit...), who holds each and whether they've seen it, and the
// F27 picker list (best fit first: free / busy / clash, from assign_picker()). One tap assigns;
// a clash asks once. A held part can be moved to someone else in one tap, or taken off with
// Unassign (5-second Undo: nothing is sent until the toast closes).
// Owner only: the partner keeps Offer (assign_ticket is owner only), crew never see it.
import '../styles/remote.css';
import '../styles/crewflow.css';
import { h } from '../lib/dom';
import { assignMenu, ownerAssign, ownerUnassign, type MenuPart } from '../lib/remote';
import { assignPicker, FREE_LABEL, FREE_TONE, runs, type PickRow } from '../lib/crewflow';
import { ask } from '../lib/ask';
import { toast, undoable } from '../lib/undo';
import { clock } from '../lib/when';
import type { Ctx } from '../modules/types';

export interface AssignTarget {
  /** A whole shoot (its parts load when opened), or one ticket's job. */
  shoot?: string | null; ticket?: string | null;
  title: string;
  /** What the closed button says before anything loads: the holder's name, or null for "Assign". */
  holder?: string | null;
  /** Assigned by Zuhayr and seen (Got it) or not; undefined when unknown. */
  seen?: boolean;
}

const PART: Record<string, string> = { shoot: 'Shoot', edit: 'Edit', design: 'Design' };
const first = (n: string | null) => (n ?? '').split(' ')[0];
let closeOpen: (() => void) | null = null; // one dropdown open at a time

/** The control, or null for anyone but Zuhayr. */
export function assignControl(ctx: Ctx, t: AssignTarget): HTMLElement | null {
  if (ctx.me.role !== 'owner') return null;
  const label = t.holder ? `${first(t.holder)}` : 'Assign';
  const btn = h('button', { type: 'button', class: 'btn small am-btn' + (t.holder ? '' : ' am-open'), 'aria-expanded': 'false', 'aria-haspopup': 'true',
    'aria-label': `${t.holder ? 'Change who has' : 'Assign'} ${t.title}` },
  label, t.seen === false ? h('span', { class: 'am-unseen', title: 'Not seen yet' }, ' · not seen') : null, h('span', { class: 'am-caret', 'aria-hidden': 'true' }, ' ▾')) as HTMLButtonElement;
  const panel = h('div', { class: 'am-panel', hidden: true, role: 'group', 'aria-label': `Assign ${t.title}` });
  const wrap = h('div', { class: 'am' }, btn, panel);
  // A row that is itself a link (schedule, Home): taps inside the control stay here.
  wrap.addEventListener('click', (e) => e.stopPropagation());

  const close = () => {
    panel.hidden = true; btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('click', outside, true); document.removeEventListener('keydown', esc);
    if (closeOpen === close) closeOpen = null;
  };
  const outside = (e: Event) => { if (!wrap.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('dialog')) close(); };
  const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  btn.onclick = () => {
    if (!panel.hidden) { close(); return; }
    closeOpen?.(); closeOpen = close;
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('click', outside, true); document.addEventListener('keydown', esc);
    void fill(ctx, t, panel, close);
  };
  return wrap;
}

async function fill(ctx: Ctx, t: AssignTarget, panel: HTMLElement, close: () => void): Promise<void> {
  panel.replaceChildren(h('div', { class: 'am-skel', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' })));
  const parts = await assignMenu({ shoot: t.shoot, ticket: t.ticket });
  if (!parts) { panel.replaceChildren(h('p', { class: 'empty' }, "Didn't load. Tap Assign again.")); return; }
  if (!parts.length) { panel.replaceChildren(h('p', { class: 'empty' }, 'No open or held parts on this job.')); return; }
  // Start on the ticket asked for, else the first open part, else the first.
  let pick = parts.find((p) => p.ticket_id === t.ticket) ?? parts.find((p) => p.status === 'open') ?? parts[0];
  const body = h('div', { class: 'am-body' });
  const tabs = parts.length > 1 ? h('div', { class: 'am-tabs', role: 'tablist' }) : null;
  const drawTabs = () => tabs?.replaceChildren(...parts.map((p) => h('button', { type: 'button', role: 'tab', class: 'chip am-tab', 'aria-selected': String(p === pick),
    onclick: (() => { pick = p; drawTabs(); void drawPart(); }) as EventListener }, PART[p.part] ?? p.part, ' · ', p.holder ? first(p.holder) : 'open')));
  const drawPart = async () => {
    body.replaceChildren(holderLine(ctx, pick, close), h('div', { class: 'am-skel', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' })));
    const rows = await assignPicker(pick.ticket_id);
    const list = !rows ? h('p', { class: 'empty' }, "The team didn't load. Try again.")
      : !rows.length ? h('p', { class: 'empty' }, 'Nobody on the team yet.')
      : h('div', { class: 'am-list' }, ...rows.map((r, i) => pickRow(ctx, pick, r, i, close)));
    body.replaceChildren(holderLine(ctx, pick, close), list);
  };
  drawTabs();
  panel.replaceChildren(...[tabs, body].filter((x): x is HTMLElement => !!x));
  await drawPart();
}

/** Who has it now and whether they've seen it, with Unassign. */
function holderLine(ctx: Ctx, p: MenuPart, close: () => void): HTMLElement {
  if (!p.person_id) return h('p', { class: 'am-holder meta' }, `${PART[p.part] ?? p.part}: open. Tap a name to assign.`);
  const seen = !p.assigned ? 'took it themselves' : p.seen_at ? `seen ${clock(p.seen_at)}` : 'not seen yet';
  const line = h('div', { class: 'am-holder' }, h('span', { class: 'meta' }, `${PART[p.part] ?? p.part}: `, h('b', {}, p.holder ?? 'Someone'), ` · ${seen}`));
  const un = h('button', { type: 'button', class: 'btn small' }, 'Unassign') as HTMLButtonElement;
  un.onclick = () => {
    un.disabled = true;
    close();
    undoable(`${first(p.holder)} is off ${p.title}.`, {
      apply: () => {}, revert: () => { un.disabled = false; },
      commit: () => ownerUnassign(p.ticket_id),
      after: (err) => { if (!err) ctx.refresh(); },
    });
  };
  line.append(un);
  return line;
}

function pickRow(ctx: Ctx, part: MenuPart, p: PickRow, i: number, close: () => void): HTMLElement {
  const has = part.person_id === p.person_id;
  const top = i === 0 && !p.clash && (p.free === 'free' || p.free === 'none');
  const tags = [
    has ? h('span', { class: 'chip on' }, 'Has it') : top ? h('span', { class: 'chip ok' }, 'Best fit') : null,
    p.free !== 'none' ? h('span', { class: 'chip ' + FREE_TONE[p.free] }, p.free === 'partial' && p.hours.length ? `Free ${runs(p.hours)}` : FREE_LABEL[p.free]) : null,
    p.clash ? h('span', { class: 'chip dg' }, `Clash: ${p.clash}`) : null,
    p.fit ? null : h('span', { class: 'chip' }, 'Not their usual work'),
    h('span', { class: 'chip' }, p.week_jobs ? `${p.week_jobs} that week` : 'None that week'),
  ];
  const b = h('button', { type: 'button', class: 'am-pick' + (top ? ' top' : ''), disabled: has },
    h('b', {}, p.name), h('span', { class: 'pk-tags' }, ...tags)) as HTMLButtonElement;
  b.onclick = async () => {
    if (p.clash && !(await ask(`${first(p.name)} is on ${p.clash} then.`, 'Assign anyway', 'They would be on two shoots at the same time.'))) return;
    b.disabled = true;
    const [err, clash] = await ownerAssign(part.ticket_id, p.person_id);
    if (err) { b.disabled = false; toast(err); return; }
    close();
    ctx.refresh(`${part.person_id ? 'Moved to' : 'Assigned to'} ${first(p.name)}. They get a notification and a Got it on Home.${clash ? ` Clash: ${clash}.` : ''}`);
  };
  return b;
}
