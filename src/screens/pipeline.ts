// Pipeline (0057): every deal from research to paid on one board. Zuhayr; Huzaifa sees it
// without money unless partner_money (the server leaves amounts and money reasons out).
//
// Top: counts per stage (tap one to filter) and this month's conversion. Filters: stuck only,
// this week, stage, person or agent. Stuck cards float to the top with the reason. Each card
// says who has the next move and what it is, with one Next step button (owner). Tap a card for
// the deal page: Lead, quotes, shoots, brief, tickets and who has them, MEGA folders,
// deliveries, payments, reminders and agent notes. Nothing here messages a client.
import '../styles/pipeline.css';
import { h } from '../lib/dom';
import { toast } from '../lib/undo';
import { ask } from '../lib/ask';
import { ago, day as dayLabel } from '../lib/when';
import { openShoot } from '../lib/shootlink';
import { ccDealPaid } from '../lib/command';
import { sendCommand } from '../lib/salesdesk';
import { markDelivered } from '../lib/mega';
import {
  byStage, pipelineBoard, pipelineDeal, pipelineNudge, queueText, SHORT, STAGES,
  type Board, type Card, type Deal, type DealShoot, type DealTicket, type Filter,
} from '../lib/pipeline';
import { assignControl } from './assignmenu';
import type { Ctx } from '../modules/types';

// Kept across redraws (pull to refresh, after an action) while the app is open.
let filter: Filter = {};
let openDeal: { lead: string | null; shoot: string | null } | null = null;

/** Remote's Stuck tile: open the board on stuck deals only. */
export function showStuck(): void { filter = { stuck: true }; openDeal = null; }

const usd = (n: number | null | undefined) => (n == null ? '' : '$' + Math.round(n).toLocaleString('en-US'));

export async function pipelineScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role === 'crew') return h('p', { class: 'empty' }, 'Pipeline is for Zuhayr and Huzaifa.');
  const root = h('div', { class: 'pl' });
  if (openDeal) void drawDeal(ctx, root, openDeal);
  else void drawBoard(ctx, root);
  return root;
}

// ---------------------------------------------------------------- board

function skeleton(): HTMLElement {
  return h('div', { class: 'skel', 'aria-busy': 'true', 'aria-label': 'Loading' },
    h('div', { class: 'pl-strip' }, ...STAGES.map(() => h('div', { class: 'pl-tile skel-row' }))),
    h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
}

async function drawBoard(ctx: Ctx, root: HTMLElement): Promise<void> {
  const head = h('div', { class: 'row-line' }, h('h2', {}, 'Pipeline'));
  root.replaceChildren(head, skeleton());
  const b = await pipelineBoard(filter);
  if (!b) {
    root.replaceChildren(head, h('div', { class: 'empty-state' }, h('p', { class: 'empty' }, "The pipeline didn't load."),
      h('button', { type: 'button', class: 'btn small', onclick: (() => void drawBoard(ctx, root)) as EventListener }, 'Try again')));
    return;
  }
  const redraw = (f: Filter) => { filter = f; void drawBoard(ctx, root); };
  root.replaceChildren(head,
    h('p', { class: 'meta muted' }, b.money ? 'Every deal from research to paid. Stuck ones first.' : 'Every deal from research to delivered. Money stays with Zuhayr.'),
    strip(b, redraw), month(b), filters(b, redraw), board(ctx, root, b));
}

function strip(b: Board, redraw: (f: Filter) => void): HTMLElement {
  return h('div', { class: 'pl-strip', role: 'group', 'aria-label': 'Deals per stage' }, ...b.stages.map((s) => {
    const on = filter.stage === s.stage;
    return h('button', { type: 'button', class: 'pl-tile' + (on ? ' on' : ''), 'aria-pressed': String(on),
      onclick: (() => redraw({ ...filter, stage: on ? undefined : s.stage })) as EventListener },
    h('b', { class: 'disp' }, String(s.count)),
    h('span', { class: 'pl-tile-l' }, SHORT[s.stage - 1]),
    s.stuck ? h('span', { class: 'pl-tile-s' }, `${s.stuck} stuck`) : null,
    b.money && s.value ? h('span', { class: 'pl-tile-v' }, usd(s.value)) : null);
  }));
}

function month(b: Board): HTMLElement {
  const m = b.month;
  const steps: [string, number][] = [['researched', m.researched], ['contacted', m.contacted], ['quoted', m.quoted],
    ['booked', m.booked], ['delivered', m.delivered], ['paid', m.paid]];
  return h('div', { class: 'pl-month' },
    h('span', { class: 'klbl' }, 'This month'),
    h('p', { class: 'pl-funnel' }, ...steps.flatMap(([k, n], i) => [i ? h('span', { class: 'pl-arrow', 'aria-hidden': 'true' }, '→') : null,
      h('span', { class: 'pl-step' }, h('b', {}, String(n)), ' ', k)])),
    b.money ? h('p', { class: 'meta muted' }, `Booked ${usd(m.booked_value ?? 0)} · collected ${usd(m.collected ?? 0)}`) : null);
}

function filters(b: Board, redraw: (f: Filter) => void): HTMLElement {
  const toggle = (label: string, on: boolean, flip: () => void) => h('button', { type: 'button', class: 'chip pl-chip' + (on ? ' on' : ''),
    'aria-pressed': String(on), onclick: flip as EventListener }, label);
  const stage = h('select', { 'aria-label': 'Stage' }, h('option', { value: '' }, 'All stages'),
    ...STAGES.map((s, i) => { const o = h('option', { value: String(i + 1) }, s) as HTMLOptionElement; o.selected = filter.stage === i + 1; return o; })) as HTMLSelectElement;
  stage.onchange = () => redraw({ ...filter, stage: stage.value ? Number(stage.value) : undefined });
  const who = h('select', { 'aria-label': 'Who has the next move' }, h('option', { value: '' }, 'Everyone'),
    h('option', { value: 'zuhayr' }, 'Zuhayr'),
    ...b.people.map((p) => h('option', { value: p.id }, p.kind === 'agent' ? `${p.name} (agent)` : p.name))) as HTMLSelectElement;
  who.value = filter.who ?? '';
  who.onchange = () => redraw({ ...filter, who: who.value || undefined });
  const any = filter.stuck || filter.week || filter.stage || filter.who;
  return h('div', { class: 'pl-filters' },
    toggle(`Stuck only${b.stuck ? ` (${b.stuck})` : ''}`, !!filter.stuck, () => redraw({ ...filter, stuck: !filter.stuck })),
    toggle('This week', !!filter.week, () => redraw({ ...filter, week: !filter.week })),
    stage, who,
    any ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => redraw({})) as EventListener }, 'Clear') : null);
}

function board(ctx: Ctx, root: HTMLElement, b: Board): HTMLElement {
  if (!b.cards.length) {
    return h('div', { class: 'empty-state' }, h('p', { class: 'empty' },
      filter.stuck ? 'Nothing is stuck.' : Object.keys(filter).some((k) => filter[k as keyof Filter]) ? 'No deals match these filters.' : 'No deals yet. Leads show up here once an agent reports one or a Lead is contacted.'));
  }
  const cols = byStage(b.cards);
  const stuck = b.cards.filter((c) => c.stuck);
  const wrap = h('div', { class: 'pl-board' });
  // Phone: stuck first as its own list, then one fold per stage. Laptop: nine columns.
  if (stuck.length && !filter.stuck) {
    wrap.append(h('section', { class: 'pl-stuck', id: 'sec-stuck' },
      h('h3', { class: 'klbl' }, `Stuck (${stuck.length})`),
      h('div', { class: 'list' }, ...stuck.slice(0, 12).map((c) => card(ctx, root, c, b.money, true))),
      stuck.length > 12 ? h('button', { type: 'button', class: 'linkbtn', onclick: (() => { filter = { ...filter, stuck: true }; void drawBoard(ctx, root); }) as EventListener },
        `All ${stuck.length} stuck`) : null));
  }
  const grid = h('div', { class: 'pl-cols' });
  cols.forEach((list, i) => {
    if (filter.stage && filter.stage !== i + 1) return;
    const col = h('details', { class: 'pl-col', open: list.length > 0 && (list.length <= 6 || !!filter.stage), id: 'sec-stage' + (i + 1) }) as HTMLDetailsElement;
    col.append(h('summary', {}, h('span', { class: 'pl-col-t' }, STAGES[i]), h('span', { class: 'pl-col-n' }, String(list.length))),
      list.length ? h('div', { class: 'list' }, ...list.map((c) => card(ctx, root, c, b.money, false))) : h('p', { class: 'empty' }, 'None'));
    grid.append(col);
  });
  wrap.append(grid);
  return wrap;
}

function card(ctx: Ctx, root: HTMLElement, c: Card, money: boolean, showStage: boolean): HTMLElement {
  const open = () => { openDeal = { lead: c.lead_id, shoot: c.shoot_id }; void drawDeal(ctx, root, openDeal); };
  const facts = [showStage ? SHORT[c.stage - 1] : null, c.day ? dayLabel(c.day) : null, money && c.value ? usd(c.value) : null,
    c.niche, c.source, c.since && c.stage <= 3 ? ago(c.since) : null].filter(Boolean).join(' · ');
  return h('article', { class: 'pl-card' + (c.stuck ? ' stuck' : '') + (c.red ? ' red' : ''), 'data-key': c.key },
    h('button', { type: 'button', class: 'pl-card-open', 'aria-label': `Open ${c.client}`, onclick: open as EventListener },
      h('span', { class: 'pl-card-top' }, h('b', { class: 'pl-client' }, c.client), c.stuck ? h('span', { class: 'chip dg pl-why' }, c.stuck) : null),
      h('span', { class: 'pl-next' }, c.who ? h('b', {}, c.who) : null, c.who ? ': ' : '', c.what),
      facts ? h('span', { class: 'meta muted' }, facts) : null),
    nextStep(ctx, root, c, false));
}

// ---------------------------------------------------------------- the Next step button

function nextStep(ctx: Ctx, root: HTMLElement, c: Card, big: boolean): HTMLElement | null {
  const owner = ctx.me.role === 'owner';
  const cls = 'btn small pl-act' + (big ? ' primary' : '');
  const again = () => (openDeal ? drawDeal(ctx, root, openDeal) : drawBoard(ctx, root));
  const run = async (btn: HTMLButtonElement, fn: () => Promise<string | null>, ok: string) => {
    btn.disabled = true;
    const err = await fn();
    btn.disabled = false;
    toast(err ?? ok);
    if (!err) void again();
  };
  const button = (label: string, fn: (b: HTMLButtonElement) => void) => {
    const b = h('button', { type: 'button', class: cls }, label) as HTMLButtonElement;
    b.onclick = (e) => { e.stopPropagation(); fn(b); };
    return b;
  };
  const notion = () => (c.url && /^https:\/\//.test(c.url) ? h('a', { class: cls, href: c.url, target: '_blank', rel: 'noopener' }, 'Open in Notion') : null);
  if (c.act === 'shoot' && c.shoot_id) return button('Open shoot', () => openShoot(ctx, c.shoot_id!, 'pipeline'));
  // Huzaifa: no actions that touch money or assign; the shoot page if there is one, else Notion.
  if (!owner) return c.shoot_id ? button('Open shoot', () => openShoot(ctx, c.shoot_id!, 'pipeline')) : notion();
  if (c.act === 'notion') return notion();
  switch (c.act) {
    case 'assign':
      return h('div', { class: 'pl-assign' }, assignControl(ctx, { shoot: c.act_ticket ? null : c.shoot_id, ticket: c.act_ticket, title: c.client }));
    case 'nudge':
      return c.act_ticket ? button(c.act_label, (b) => void run(b, async () => {
        const [err] = await pipelineNudge(c.act_ticket!);
        return err;
      }, 'Nudged. They get it in their Inbox.')) : null;
    case 'delivered':
      return c.act_ticket ? button('Mark delivered', (b) => void (async () => {
        if (!(await ask(`Mark ${c.client} delivered?`, 'Mark delivered', 'Uses the job\'s Delivery folder. The editor can still deliver a new version.'))) return;
        await run(b, async () => (await markDelivered(c.act_ticket!))[0], 'Marked delivered.');
      })()) : null;
    case 'gotit':
      return c.lead_id ? button('Got it', (b) => void (async () => {
        if (!(await ask(`Money from ${c.client} landed?`, 'Got it', 'Slate marks the Notion Lead paid within 5 minutes.'))) return;
        await run(b, () => ccDealPaid(c.lead_id!), 'Got it. Notion updates within 5 minutes.');
      })()) : null;
    case 'queue':
      return c.agent ? button(c.act_label, () => void queueSheet(c, () => void again())) : notion();
    case 'proposal':
      return button('Review booking', () => ctx.go('home'));
    case 'finalize':
      return button(c.act_label, () => ctx.go('salesdesk'));
    default:
      return notion();
  }
}

// "Queue for <agent>": a note the agent picks up on its next run. Editable before sending.
function queueSheet(c: Card, done: () => void): void {
  const box = h('textarea', { rows: '3', maxlength: '2000', 'aria-label': `Note for ${c.agent}` }) as HTMLTextAreaElement;
  box.value = queueText(c);
  const send = h('button', { type: 'button', class: 'btn primary big' }, `Queue for ${c.agent}`) as HTMLButtonElement;
  const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel') as HTMLButtonElement;
  const dlg = h('dialog', { class: 'sheet ask', 'aria-label': `Queue for ${c.agent}` }, h('div', { class: 'sheet-body' },
    h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, `Queue for ${c.agent}`), box,
    h('p', { class: 'meta muted' }, 'The agent gets it at its next run. The message to the client stays with the agent.'),
    h('div', { class: 'stack mt10' }, send, cancel))) as HTMLDialogElement;
  send.onclick = async () => {
    if (!box.value.trim()) { toast('Write what the agent should do.'); return; }
    send.disabled = true;
    const err = await sendCommand(c.agent!, 'command', box.value, c.lead_id);
    send.disabled = false;
    if (err) { toast(err); return; }
    dlg.close();
    toast(`Queued for ${c.agent}'s next run.`);
    done();
  };
  cancel.onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  box.focus();
}

// ---------------------------------------------------------------- one deal

async function drawDeal(ctx: Ctx, root: HTMLElement, key: { lead: string | null; shoot: string | null }): Promise<void> {
  const back = h('button', { type: 'button', class: 'btn small ghost', onclick: (() => { openDeal = null; void drawBoard(ctx, root); }) as EventListener }, '← Pipeline');
  root.replaceChildren(back, h('div', { class: 'skel', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' })));
  const d = await pipelineDeal(key.lead, key.shoot);
  if (!d) {
    root.replaceChildren(back, h('div', { class: 'empty-state' }, h('p', { class: 'empty' }, "This deal didn't load, or it's gone."),
      h('button', { type: 'button', class: 'btn small', onclick: (() => void drawDeal(ctx, root, key)) as EventListener }, 'Try again')));
    return;
  }
  const c = d.card;
  const name = d.lead?.business ?? c?.client ?? d.shoots[0]?.title ?? 'Deal';
  root.replaceChildren(back,
    h('header', { class: 'pl-deal-head' },
      h('h2', {}, name),
      h('p', { class: 'meta' }, c ? h('span', { class: 'chip on' }, c.stage_label) : null, c?.stuck ? h('span', { class: 'chip dg' }, c.stuck) : null),
      c ? h('p', { class: 'pl-next big' }, c.who ? h('b', {}, c.who) : null, c.who ? ': ' : '', c.what) : null,
      c ? h('div', { class: 'actions' }, nextStep(ctx, root, c, true)) : null),
    ...[leadPart(d), moneyPart(d), salesPart(d), ...d.shoots.map((s) => shootPart(ctx, root, s)),
      remindersPart(d), notesPart(d), historyPart(d)].filter((x): x is HTMLElement => !!x));
}

const part = (id: string, title: string, ...kids: (Node | null)[]) => h('section', { class: 'section pl-part', id: 'sec-' + id }, h('h3', { class: 'klbl' }, title), ...kids);
const fact = (k: string, v: string | null | undefined) => (v ? h('div', { class: 'pl-fact' }, h('span', { class: 'muted' }, k), h('span', {}, v)) : null);
const link = (label: string, url: string | null | undefined) => (url && /^https:\/\//.test(url) ? h('a', { class: 'btn small ghost', href: url, target: '_blank', rel: 'noopener' }, label) : null);

function leadPart(d: Deal): HTMLElement | null {
  const l = d.lead;
  if (!l) return part('lead', 'Lead', h('p', { class: 'empty' }, 'No Notion Lead on this shoot (a retainer or one-off from the schedule).'));
  return part('lead', 'Lead',
    h('div', { class: 'pl-facts' },
      fact('Status', [l.status, l.deal_stage].filter(Boolean).join(' · ')), fact('Agent', l.agent?.name ?? l.owner_chat), fact('Source', l.source),
      fact('Deal date', l.deal_date ? dayLabel(l.deal_date) : null), fact('Follow up', l.next_follow_up ? dayLabel(l.next_follow_up) : null),
      fact('Next move', l.next_move), fact('Move due', l.move_due ? dayLabel(l.move_due) : null),
      fact('Contacted', l.contacted_at ? ago(l.contacted_at) : null), fact('Last change', l.edited_at ? ago(l.edited_at) : null)),
    l.notes ? h('details', { class: 'fold' }, h('summary', {}, 'Intake notes'), h('p', { class: 'pl-pre' }, l.notes)) : null,
    h('div', { class: 'actions mt8' }, link('Open in Notion', l.url)));
}

function moneyPart(d: Deal): HTMLElement | null {
  const l = d.lead;
  if (!d.money || !l) return null;
  return part('money', 'Payments', h('div', { class: 'pl-facts' },
    fact('Job value', l.value != null ? usd(l.value) : null), fact('Pay status', l.pay_status), fact('Deposit', l.deposit != null ? usd(l.deposit) : null),
    fact('Collected', l.collected != null ? usd(l.collected) : null), fact('Owed now', l.owed ? usd(l.owed) : null),
    fact('Pay due', l.pay_due ? dayLabel(l.pay_due) : null), fact('Paid on', l.paid_on ? dayLabel(l.paid_on) : null),
    fact('Got it', l.got_it ? `${usd(l.got_it.amount)} · ${ago(l.got_it.at)}${l.got_it.notion_at ? ' · in Notion' : ' · writing to Notion'}` : null)));
}

function salesPart(d: Deal): HTMLElement | null {
  const rows: HTMLElement[] = [
    ...d.quotes.map((q) => h('li', {}, h('b', {}, 'Quote'), ` ${ago(q.at)}`, q.picked ? ` · ${q.picked}` : '', d.money && q.price != null ? ` · ${usd(q.price)}` : '', q.status ? ` · ${q.status}` : '')),
    ...d.proposals.map((p) => h('li', {}, h('b', {}, 'Booking'), ` from ${p.source}`, p.day ? ` for ${dayLabel(p.day)}` : '', p.start_time ? ` ${p.start_time}` : '', ` · ${p.status === 'open' ? 'waiting on you' : p.status}`)),
    ...d.finalize.map((f) => h('li', {}, h('b', {}, f.auto ? 'Auto-booked' : 'Finalize'), ` ${ago(f.at)} · ${f.status}`, f.error ? ` · ${f.error}` : '',
      d.money && f.price ? ` · ${usd(f.price)}` : '', f.shoot_url ? ' ' : '', link('Notion shoot', f.shoot_url))),
  ];
  if (!rows.length) return null;
  return part('sales', 'Quote and booking', h('ul', { class: 'pl-ul' }, ...rows));
}

const PART: Record<string, string> = { shoot: 'Shoot', edit: 'Edit', design: 'Design' };
function ticketState(t: DealTicket): string {
  if (t.part === 'shoot') return t.status === 'open' ? 'Needs crew' : t.uploaded_at ? `Raw uploaded ${ago(t.uploaded_at)}` : t.status === 'done' ? 'Done, raw not uploaded' : 'Has it';
  if (t.delivered_at || t.status === 'done') return t.delivered_at ? `Delivered ${ago(t.delivered_at)}` : 'Done';
  if (t.status === 'open') return 'Needs an editor';
  return t.due ? `Due ${dayLabel(t.due)}` : 'In progress';
}

function shootPart(ctx: Ctx, root: HTMLElement, s: DealShoot): HTMLElement {
  const owner = ctx.me.role === 'owner';
  const f = s.folders ?? {};
  const tickets = s.tickets.map((t) => h('li', { class: 'pl-ticket' },
    h('div', { class: 'row-line' },
      h('span', {}, h('b', {}, PART[t.part] ?? t.part), t.kind ? ` · ${t.kind}` : '', ' · ', t.holder ?? 'Open'),
      h('span', { class: 'meta muted' }, ticketState(t))),
    t.revisions ? h('p', { class: 'meta muted' }, `Revisions: ${t.revisions}${t.changes ? ' · changes asked' : ''}`) : null,
    owner ? ticketActions(ctx, root, t) : null));
  return part('shoot-' + s.id, `Shoot · ${dayLabel(s.day)}`,
    h('p', {}, h('b', {}, s.title), s.start_time ? ` · ${s.call_time ?? s.start_time}` : '', s.place ? ` · ${s.place}` : '', s.status === 'tentative' ? ' · tentative' : ''),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn small', onclick: (() => openShoot(ctx, s.id, 'pipeline')) as EventListener }, 'Open shoot'),
      h('button', { type: 'button', class: 'btn small ghost', onclick: (() => openShoot(ctx, s.id, 'pipeline', 'brief')) as EventListener }, s.brief ? 'Brief' : 'No brief yet'),
      link('Raw', f.raw ?? f.folder), link('Edits', f.edits), link('Delivery', f.delivery ?? f.final)),
    s.tickets.length ? h('ul', { class: 'pl-ul' }, ...tickets) : h('p', { class: 'empty' }, 'No tickets on this shoot yet.'),
    s.deliverables.length ? h('ul', { class: 'pl-ul' }, ...s.deliverables.map((x) => h('li', {}, h('b', {}, x.deliverable), x.step ? ` · ${x.step}` : '',
      x.holder ? ` · ${x.holder}` : '', x.due ? ` · due ${dayLabel(x.due)}` : ''))) : null);
}

// Assign while the part is open or held; Nudge while raw or the edit is still owed.
function ticketActions(ctx: Ctx, root: HTMLElement, t: DealTicket): HTMLElement | null {
  const finished = t.status === 'done' || !!t.delivered_at;
  const owed = !!t.person_id && (t.part === 'shoot' ? !t.uploaded_at : !finished);
  if (finished && !owed) return null;
  return h('div', { class: 'actions' },
    finished ? null : assignControl(ctx, { ticket: t.id, title: t.title, holder: t.holder, seen: t.person_id ? !!t.seen_at : undefined }),
    owed ? nudgeBtn(ctx, root, t) : null);
}

function nudgeBtn(ctx: Ctx, root: HTMLElement, t: DealTicket): HTMLElement {
  const b = h('button', { type: 'button', class: 'btn small ghost' }, t.part === 'shoot' ? 'Nudge for raw' : 'Nudge') as HTMLButtonElement;
  b.onclick = async () => {
    b.disabled = true;
    const [err, name] = await pipelineNudge(t.id);
    b.disabled = false;
    toast(err ?? `Nudged ${name ?? 'them'}.`);
    if (!err && openDeal) void drawDeal(ctx, root, openDeal);
  };
  return b;
}

function remindersPart(d: Deal): HTMLElement | null {
  if (!d.reminders.length) return null;
  return part('reminders', 'Deal clock', h('ul', { class: 'pl-ul' }, ...d.reminders.map((r) => h('li', { class: r.done_at ? 'muted' : '' },
    r.title ?? r.kind, ' · ', r.done_at ? `done ${ago(r.done_at)}` : ago(r.at)))));
}

function notesPart(d: Deal): HTMLElement | null {
  if (!d.notes.length) return null;
  return part('notes', 'Agent notes', h('ul', { class: 'pl-ul' }, ...d.notes.map((n) => h('li', {},
    h('b', {}, n.agent), ` · ${ago(n.at)} · `, n.title ?? n.kind, n.body ? h('p', { class: 'meta muted pl-pre' }, n.body) : null, link('Open', n.link)))));
}

function historyPart(d: Deal): HTMLElement | null {
  if (!d.stages.length) return null;
  return h('details', { class: 'fold pl-part' }, h('summary', {}, 'Deal stage history'),
    h('ul', { class: 'pl-ul' }, ...d.stages.map((s) => h('li', {}, h('b', {}, s.stage), ` · ${ago(s.at)}`))));
}
