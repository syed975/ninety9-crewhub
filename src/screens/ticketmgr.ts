// Tickets (F62, 0074): Zuhayr's one place to manage tickets. Huzaifa sees the list read only; crew never.
//
//   To ticket   what isn't a ticket yet: grey bookings from the texts / WhatsApp / Gmail / Thumbtack / IG /
//               Slack scan, drops, agent bookings, Deal Desk wins, and Finalize wins that never made a shoot.
//               Make ticket (the Edit sheet, filled in), Make retainer / meeting (the 0067 sheets), Dismiss.
//   The list    Open / Taken / Needs crew / Edits / Past 7 days / Cancelled, search, date range,
//               shown as two rows: Recording (shoot parts) and Editing (edit / design parts).
//               Each row: Edit, Assign or Unassign, Remove (Undo 24 h), Repost to Slack. Bulk: remove, unassign.
// Every change is written back to the Notion Shoot by the server (shoot_writes), so the sync keeps it.
import '../styles/ticketmgr.css';
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { toast, undoable } from '../lib/undo';
import { crewList } from '../lib/data';
import { whoIsFree } from '../lib/shoots';
import { assignPicker } from '../lib/crewflow';
import { day as dayLabel, todayCentral } from '../lib/when';
import { niceTime, type Grey } from '../lib/schedgrey';
import {
  FILTERS, inFilter, matches, tmAssign, tmDismiss, tmInbox, tmList, tmRemove, tmRepost, tmSave, tmUnassign, tmUndo, TYPES, whenOf,
  type Filter, type InboxItem, type TmRow, type TmSave,
} from '../lib/ticketmgr';
import { emptyState, segScroller } from './ui';
import type { Ctx } from '../modules/types';

const SAFE = /^#[0-9a-f]{3,8}$/i;
const first = (n: string | null | undefined) => (n ?? '').split(' ')[0];
const STATUS: Record<string, [string, string]> = {
  open: ['Open', 'wn'], grabbed: ['Taken', 'ok'], in_progress: ['In progress', 'in'], done: ['Done', ''], cancelled: ['Removed', 'dg'],
};
const PART: Record<string, string> = { shoot: 'Shoot', edit: 'Edit', design: 'Design' };

// Kept between redraws while the app is open.
let filter: Filter = 'open';
let query = '';
let fromDay = '';
let toDay = '';

/** The person's color through CSSOM (no style attribute: CSP). */
function tint(el: HTMLElement, color: string | null | undefined): void {
  if (color && SAFE.test(color.trim())) el.style.setProperty('--who', color.trim());
}

/** "18:30" → for a time input from "6:30 PM"; '' when it can't be read. */
function to24(t: string | null | undefined): string {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(t ?? '');
  if (!m || (!m[2] && !m[3])) return '';
  let hh = Number(m[1]);
  if (/pm/i.test(m[3] ?? '') && hh < 12) hh += 12;
  if (/am/i.test(m[3] ?? '') && hh === 12) hh = 0;
  return hh > 23 ? '' : `${String(hh).padStart(2, '0')}:${m[2] ?? '00'}`;
}

export async function ticketsScreen(ctx: Ctx): Promise<HTMLElement> {
  const owner = ctx.me.role === 'owner';
  if (ctx.me.role === 'crew') return h('p', { class: 'empty' }, 'Tickets is for Zuhayr and Huzaifa.');
  const today = todayCentral();
  const reload = () => ctx.refresh();
  const inboxHost = h('section', { class: 'tm-inbox', id: 'sec-toticket', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
  const listHost = h('div', { class: 'tm-list', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
  const head = h('div', { class: 'tm-head' }, h('h2', {}, 'Tickets'),
    owner ? h('button', { type: 'button', class: 'btn small primary', onclick: (() => editSheet(ctx, null, null, reload)) as EventListener }, 'New ticket') : null);
  const root = h('div', { class: 'tm' }, head, owner ? inboxHost : null, listHost);

  void (async () => {
    const [rows, inbox] = await Promise.all([tmList(), owner ? tmInbox() : Promise.resolve([] as InboxItem[])]);
    if (owner) drawInbox(ctx, inboxHost, inbox, today, reload);
    listHost.removeAttribute('aria-busy');
    if (!rows) { listHost.replaceChildren(emptyState("Tickets didn't load.", ['Try again', reload])); return; }
    drawList(ctx, listHost, rows, today, reload);
  })();
  return root;
}

// ---------------------------------------------------------------- To ticket inbox

function drawInbox(ctx: Ctx, host: HTMLElement, items: InboxItem[] | null, today: string, reload: () => void): void {
  host.removeAttribute('aria-busy');
  const headRow = (n: number | null) => h('div', { class: 'tm-ih' }, h('h3', { class: 'klbl' }, 'To ticket'), n ? h('span', { class: 'chip in' }, String(n)) : null);
  if (!items) { host.replaceChildren(headRow(null), h('p', { class: 'empty' }, "The inbox didn't load. Pull down to refresh.")); return; }
  if (!items.length) { host.replaceChildren(headRow(null), h('p', { class: 'meta muted' }, 'Nothing waiting. New bookings from texts, drops and agents land here.')); return; }
  host.replaceChildren(headRow(items.length), h('div', { class: 'tm-cards' }, ...items.map((x) => inboxCard(ctx, x, today, reload))));
}

const TYPE_NAME: Record<string, string> = { shoot: 'Shoot', edit: 'Edit', retainer: 'Retainer', meeting: 'Meeting' };
function sourceChip(x: InboxItem): string {
  if (x.from === 'win') return 'Won deal';
  if (['WhatsApp', 'Gmail', 'Thumbtack', 'Instagram', 'Slack'].includes(x.source)) return x.source;
  return x.source === 'Drop' ? 'Drop' : x.source === 'Deal Desk' ? 'Won deal' : x.source === 'Agent' ? 'Agent' : x.source === 'Messages' ? 'Texts' : x.source;
}

function inboxCard(ctx: Ctx, x: InboxItem, today: string, reload: () => void): HTMLElement {
  const card = h('article', { class: 'tm-card', id: 'tt-' + x.id },
    h('div', { class: 'tm-ch' }, h('span', { class: 'chip' }, sourceChip(x)), h('span', { class: 'tm-type' }, TYPE_NAME[x.type] ?? 'Shoot'),
      x.check_year ? h('span', { class: 'chip wn' }, 'Check the year') : null,
      x.past ? h('span', { class: 'chip' }, 'Past date') : null),
    h('b', { class: 'tm-ct' }, x.client),
    h('span', { class: 'meta' }, [x.day ? dayLabel(x.day, today) : 'No date', niceTime(x.start_time) ?? 'Time TBD', x.place, x.kind].filter(Boolean).join(' · ')),
    x.quote ? h('span', { class: 'tm-said' }, x.from === 'win' ? `Finalize stopped: ${x.quote}` : `${x.who ? x.who + ': ' : ''}“${x.quote}”`) : null);
  const make = h('button', { type: 'button', class: 'btn small primary' }, 'Make ticket') as HTMLButtonElement;
  make.onclick = () => editSheet(ctx, null, x, reload);
  const acts = h('div', { class: 'tm-acts' }, make);
  if (x.from === 'proposal' && (x.type === 'retainer' || x.type === 'meeting')) {
    const g = { ...x, id: x.id, lead_id: null, clash: null, no_crew: false, person: null, person_id: x.person_id ?? null } as unknown as Grey;
    acts.append(h('button', { type: 'button', class: 'btn small', onclick: (() => {
      void import('./schedgrey').then((m) => (x.type === 'retainer' ? m.retainerSheet(g, reload) : m.meetingSheet(g, today, reload)));
    }) as EventListener }, x.type === 'retainer' ? 'Make retainer' : 'Make meeting'));
  }
  const dismiss = h('button', { type: 'button', class: 'btn small' }, 'Dismiss') as HTMLButtonElement;
  dismiss.onclick = () => reasonSheet(`Dismiss ${x.client}?`, 'Dismiss', 'Not a booking, already on the schedule…', async (why) => {
    const err = await tmDismiss(x.from, x.id, why);
    if (err) return err;
    card.hidden = true;
    toast(`Dismissed: ${x.client}.`);
    return null;
  });
  acts.append(dismiss);
  card.append(acts);
  return card;
}

// ---------------------------------------------------------------- the list

function drawList(ctx: Ctx, host: HTMLElement, rows: TmRow[], today: string, reload: () => void): void {
  const owner = ctx.me.role === 'owner';
  const picked = new Set<string>();
  const body = h('div', { class: 'tm-rows' });
  const bulk = h('div', { class: 'tm-bulk', hidden: true });
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Show' });
  const search = h('input', { type: 'search', placeholder: 'Search client, place, who', 'aria-label': 'Search', value: query }) as HTMLInputElement;
  const from = h('input', { type: 'date', 'aria-label': 'From' }) as HTMLInputElement; from.value = fromDay;
  const to = h('input', { type: 'date', 'aria-label': 'To' }) as HTMLInputElement; to.value = toDay;
  const count = (f: Filter) => rows.filter((r) => inFilter(r, f, today)).length;

  const draw = () => {
    tabs.replaceChildren(...FILTERS.map(([k, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === filter), onclick: (() => {
      filter = k; picked.clear(); draw();
    }) as EventListener }, `${label} ${count(k) || ''}`.trim())));
    const shown = rows.filter((r) => inFilter(r, filter, today) && matches(r, query, fromDay, toDay))
      .sort((a, b) => (whenOf(a) ?? '9999').localeCompare(whenOf(b) ?? '9999') || (a.job).localeCompare(b.job));
    if (filter === 'past' || filter === 'cancelled') shown.reverse(); // newest first
    // Two separate rows (ticket restart, 12/24): Recording = shoot parts, Editing = edit / design.
    // Needs crew is shoots only and Edits is edits only, so those show the one row.
    const nothing = query || fromDay || toDay ? 'Nothing matches.' : 'Nothing here.';
    const rowsFor = (rec: boolean) => shown.filter((r) => (r.part === 'shoot') === rec);
    const section = (rec: boolean) => {
      const list = rowsFor(rec);
      return h('section', { class: 'tm-sec', id: rec ? 'tm-recording' : 'tm-editing' },
        h('div', { class: 'tm-ih' }, h('h3', { class: 'klbl' }, rec ? 'Recording' : 'Editing'), list.length ? h('span', { class: 'chip' }, String(list.length)) : null),
        ...(list.length ? list.map((r) => row(r)) : [h('p', { class: 'meta muted' }, nothing)]));
    };
    body.replaceChildren(...(filter === 'needs' ? [section(true)] : filter === 'edits' ? [section(false)] : [section(true), section(false)]));
    drawBulk();
  };
  const drawBulk = () => {
    bulk.hidden = !picked.size;
    if (!picked.size) return;
    const sel = rows.filter((r) => picked.has(r.id));
    const held = sel.filter((r) => r.person && ['grabbed', 'in_progress'].includes(r.status));
    bulk.replaceChildren(...[h('span', { class: 'tm-bn' }, `${picked.size} picked`),
      h('button', { type: 'button', class: 'btn small', onclick: (() => removeFlow(sel, rows, reload)) as EventListener }, 'Remove'),
      held.length ? h('button', { type: 'button', class: 'btn small', onclick: (async () => {
        if (!(await ask(`Unassign ${held.length}?`, 'Unassign', 'They go back to open. Each person is told.'))) return;
        const errs = (await Promise.all(held.map((r) => tmUnassign(r.id)))).filter(Boolean);
        toast(errs.length ? String(errs[0]) : `Unassigned ${held.length}.`);
        reload();
      }) as EventListener }, 'Unassign') : null,
      h('button', { type: 'button', class: 'linkbtn', onclick: (() => { picked.clear(); draw(); }) as EventListener }, 'Clear')].filter((x): x is HTMLElement => !!x));
  };

  const row = (r: TmRow): HTMLElement => {
    const st = STATUS[r.status] ?? [r.status, ''];
    const d = whenOf(r);
    const when = [d ? (r.part !== 'shoot' && r.due ? 'Due ' : '') + dayLabel(d, today) : 'No date', r.part === 'shoot' ? niceTime(r.start_time) : null].filter(Boolean).join(' · ');
    const who = h('span', { class: 'chip tm-who' + (r.person ? ' on' : '') }, h('span', { class: 'tm-dot', 'aria-hidden': 'true' }), r.person ? first(r.person.name) : 'Nobody');
    tint(who, r.person?.color);
    const w = r.write;
    const card = h('article', { class: 'tm-row' + (r.status === 'cancelled' ? ' off' : ''), id: 'tm-' + r.id },
      h('div', { class: 'tm-l1' },
        h('b', { class: 'tm-cl' }, r.client ?? r.job),
        h('span', { class: 'tm-part' }, PART[r.part] + (r.kind && r.part === 'shoot' ? ' · ' + r.kind : ''))),
      r.client && r.client !== r.job ? h('span', { class: 'meta muted tm-job' }, r.job) : null,
      h('span', { class: 'meta' }, [when, r.place].filter(Boolean).join(' · ')),
      h('div', { class: 'tm-chips' }, who, h('span', { class: 'chip ' + st[1] }, st[0]),
        r.part === 'shoot' && r.spots ? h('span', { class: 'chip' }, `Crew: ${r.spots}`) : null,
        w && (w.status === 'queued' || w.status === 'working') ? h('span', { class: 'chip in' }, 'Saving to Notion') : null,
        w && w.status === 'error' ? h('span', { class: 'chip dg', title: w.error ?? '' }, 'Notion didn’t take it') : null,
        r.posted && r.status === 'open' ? h('span', { class: 'chip' }, 'In #tickets') : null,
        r.removal?.reason ? h('span', { class: 'meta muted' }, r.removal.reason) : null));
    if (!owner) return card;
    const box = h('input', { type: 'checkbox', class: 'tm-pick', 'aria-label': `Pick ${r.client ?? r.job}` }) as HTMLInputElement;
    box.checked = picked.has(r.id);
    box.disabled = r.status === 'cancelled' || r.status === 'done';
    box.onchange = () => { if (box.checked) picked.add(r.id); else picked.delete(r.id); drawBulk(); };
    card.prepend(box);
    const acts = h('div', { class: 'tm-acts' });
    if (r.status === 'cancelled') {
      if (r.removal) {
        const removal = r.removal.id;
        acts.append(h('button', { type: 'button', class: 'btn small', onclick: (async () => {
          const err = await tmUndo(removal);
          toast(err ?? 'Back on. Notion is updated too.');
          if (!err) reload();
        }) as EventListener }, 'Undo'));
      }
    } else if (r.status !== 'done') {
      acts.append(h('button', { type: 'button', class: 'btn small', onclick: (() => editSheet(ctx, r, null, reload, rows)) as EventListener }, 'Edit'));
      if (r.person) {
        acts.append(h('button', { type: 'button', class: 'btn small', onclick: (async () => {
          if (!(await ask(`Take ${first(r.person!.name)} off?`, 'Unassign', 'It goes back to open. They are told.'))) return;
          const err = await tmUnassign(r.id);
          toast(err ?? 'Unassigned. Open again.');
          if (!err) reload();
        }) as EventListener }, 'Unassign'));
      }
      acts.append(h('button', { type: 'button', class: 'btn small', onclick: (() => pickSheet(r, reload)) as EventListener }, r.person ? 'Reassign' : 'Assign'));
      acts.append(h('button', { type: 'button', class: 'btn small', onclick: (() => removeFlow([r], rows, reload)) as EventListener }, 'Remove'));
      if (r.status === 'open') {
        acts.append(h('button', { type: 'button', class: 'btn small', onclick: (async () => {
          const err = await tmRepost(r.id);
          toast(err ?? 'Goes to #tickets within 5 minutes.');
        }) as EventListener }, 'Repost to Slack'));
      }
    }
    if (acts.childElementCount) card.append(acts);
    return card;
  };

  search.oninput = () => { query = search.value; draw(); };
  from.onchange = () => { fromDay = from.value; draw(); };
  to.onchange = () => { toDay = to.value; draw(); };
  host.replaceChildren(segScroller(tabs),
    h('div', { class: 'tm-find' }, search, h('label', { class: 'tm-dl' }, 'From', from), h('label', { class: 'tm-dl' }, 'To', to)),
    bulk, body);
  draw();
}

// ---------------------------------------------------------------- sheets

function sheetShell(title: string, fields: (HTMLElement | null)[], button: string, save: (btn: HTMLButtonElement) => Promise<string | null>): HTMLDialogElement {
  const go = h('button', { type: 'button', class: 'btn primary big' }, button) as HTMLButtonElement;
  const msg = h('p', { class: 'meta err', role: 'alert' });
  const dlg = h('dialog', { class: 'sheet ask tm-sheet', 'aria-label': title }, h('div', { class: 'sheet-body' },
    h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, title), ...fields, msg,
    h('div', { class: 'stack mt10' }, go, h('button', { type: 'button', class: 'btn', onclick: (() => dlg.close()) as EventListener }, 'Cancel')))) as HTMLDialogElement;
  go.onclick = async () => {
    go.disabled = true;
    const err = await save(go);
    go.disabled = false;
    if (err) { msg.textContent = err; return; }
    dlg.close();
  };
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
const fld = (label: string, el: HTMLElement) => h('label', { class: 'fld' }, label, el);

/** One reason line + one button. */
function reasonSheet(title: string, button: string, hint: string, run: (why: string | null) => Promise<string | null>): void {
  const why = h('input', { type: 'text', maxlength: '200', placeholder: hint }) as HTMLInputElement;
  sheetShell(title, [fld('Reason (optional)', why)], button, () => run(why.value.trim() || null));
}

/**
 * Edit sheet. r: edit that ticket's job. x: Make ticket from an inbox item. Neither: New ticket.
 * Save edits the job + shoot (Notion follows); Create makes the shoot, its spots (+ edit part for
 * Photo / Video), the Notion page, and marks the inbox item done.
 */
function editSheet(_ctx: Ctx, r: TmRow | null, x: InboxItem | null, reload: () => void, all: TmRow[] = []): void {
  const today = todayCentral();
  const isNew = !r;
  const kindIn = r?.kind ?? x?.kind ?? null;
  const typeOpts = [...TYPES];
  // Exact match first. The loose one is only for new tickets ("wedding video" from a text → Video): on an
  // edit it would quietly change the job's own Type here and in Notion.
  const want = kindIn ? TYPES.find((t) => t.toLowerCase() === kindIn.toLowerCase())
    ?? (isNew ? TYPES.find((t) => kindIn.toLowerCase().includes(t.toLowerCase())) : undefined) : null;
  if (kindIn && !want) typeOpts.push(kindIn);
  const type = h('select', { 'aria-label': 'Type' }, ...typeOpts.map((t) => h('option', { value: t }, t))) as HTMLSelectElement;
  type.value = want ?? kindIn ?? (x?.type === 'edit' ? 'Edit only' : 'Video');
  const client = h('input', { type: 'text', maxlength: '120', placeholder: 'Client' }) as HTMLInputElement; client.value = r?.client ?? x?.client ?? '';
  const title = h('input', { type: 'text', maxlength: '200', placeholder: 'Client – what it is' }) as HTMLInputElement;
  title.value = r?.job ?? (x ? `${x.client} – ${(want ?? x.kind ?? 'shoot').toLowerCase()}` : '');
  const date = h('input', { type: 'date', 'aria-label': 'Date' }) as HTMLInputElement; date.value = r?.day ?? x?.day ?? '';
  const start = h('input', { type: 'time', step: '900', 'aria-label': 'Start' }) as HTMLInputElement; start.value = to24(r?.start_time ?? x?.start_time);
  const end = h('input', { type: 'time', step: '900', 'aria-label': 'End' }) as HTMLInputElement; end.value = to24(r?.end_time);
  const call = h('input', { type: 'time', step: '300', 'aria-label': 'Call time' }) as HTMLInputElement; call.value = to24(r?.call_time);
  const place = h('input', { type: 'text', maxlength: '300', placeholder: 'Address or venue' }) as HTMLInputElement; place.value = r?.place ?? x?.place ?? '';
  const hours = h('input', { type: 'number', min: '0', max: '24', step: '0.5', inputmode: 'decimal' }) as HTMLInputElement;
  hours.value = String(r?.hours ?? x?.hours ?? 2);
  const spots = h('select', { 'aria-label': 'Crew needed' }, ...[1, 2, 3, 4].map((n) => h('option', { value: String(n) }, String(n)))) as HTMLSelectElement;
  spots.value = String(Math.min(4, Math.max(1, r?.spots ?? r?.live_spots ?? 1)));
  // Save writes this date to the job's edit part, so a shoot row shows that part's date (empty would clear it).
  const editPart = all.find((e) => e.group_id === r?.group_id && e.part !== 'shoot' && e.status !== 'cancelled');
  const due = h('input', { type: 'date', 'aria-label': 'Editor due' }) as HTMLInputElement; due.value = r?.part === 'shoot' ? editPart?.due ?? '' : r?.due ?? '';
  const note = h('textarea', { rows: '3', maxlength: '2000', placeholder: 'Parking, what to bring, who to ask for' }) as HTMLTextAreaElement; note.value = r?.note ?? '';

  // New jobs: who's on it (active people; free that day first). Edits change people with Assign.
  const crewBox = h('div', { class: 'tm-crew' }, h('p', { class: 'meta muted' }, 'Loading the team…'));
  const chosen: string[] = [];
  const loadCrew = async () => {
    const [ppl, free] = await Promise.all([crewList(), date.value ? whoIsFree(date.value) : Promise.resolve([])]);
    const active = ppl.filter((p) => p.active);
    if (!active.length) { crewBox.replaceChildren(h('p', { class: 'meta muted' }, 'Nobody on the team yet.')); return; }
    const isFree = (id: string) => free.some((f) => f.person_id === id && f.free.length && !f.booked.length);
    active.sort((a, b) => Number(isFree(b.id)) - Number(isFree(a.id)) || a.name.localeCompare(b.name));
    if (x?.person_id && !chosen.length) chosen.push(x.person_id);
    for (const n of x?.crew ?? []) { const p = active.find((a) => first(a.name).toLowerCase() === first(n).toLowerCase()); if (p && !chosen.includes(p.id)) chosen.push(p.id); }
    crewBox.replaceChildren(...active.map((p) => {
      const b = h('input', { type: 'checkbox', value: p.id }) as HTMLInputElement;
      b.checked = chosen.includes(p.id);
      b.onchange = () => { const i = chosen.indexOf(p.id); if (b.checked && i < 0) chosen.push(p.id); if (!b.checked && i >= 0) chosen.splice(i, 1); };
      return h('label', { class: 'cbx' }, b, p.name, isFree(p.id) ? h('span', { class: 'chip ok' }, 'free') : null);
    }));
  };
  if (isNew) { void loadCrew(); date.onchange = () => void loadCrew(); }

  const editOnly = () => /^edit/i.test(type.value);
  const yearNote = x?.check_year ? h('p', { class: 'meta wn' }, 'This date is almost a year out. Check the year.') : null;
  const fields = [
    yearNote, fld('Type', type), fld('Client', client), fld('Title', title),
    h('div', { class: 'sd-two' }, fld('Date', date), fld('Crew needed', spots)),
    h('div', { class: 'sd-two' }, fld('Start', start), fld('End', end)),
    h('div', { class: 'sd-two' }, fld('Call time', call), fld('Hours', hours)),
    fld('Place', place), fld('Editor due', due), fld('Brief / notes for crew', note),
    isNew ? h('div', { class: 'fld' }, 'Crew (leave empty for open tickets)', crewBox) : null,
    h('p', { class: 'meta muted' }, isNew ? 'Makes the shoot, its tickets and the Notion page.' : 'Saves here and in Notion.'),
  ];
  sheetShell(isNew ? (x ? `Ticket for ${x.client}` : 'New ticket') : `Edit ${r!.client ?? r!.job}`, fields, isNew ? 'Create' : 'Save', async () => {
    if (!date.value && !editOnly()) return 'Pick a date.';
    if (isNew && date.value && date.value < today && !editOnly()) return 'That date has passed.';
    const h0 = hours.value === '' ? 0 : Number(hours.value);
    if (!(h0 >= 0 && h0 <= 24)) return 'Hours are 0 to 24.';
    const p: TmSave = {
      group_id: r?.group_id ?? null, kind: type.value || null, title: title.value.trim() || null, client: client.value.trim() || null,
      day: date.value || null, start_time: niceTime(start.value || null), end_time: niceTime(end.value || null), call_time: niceTime(call.value || null),
      place: place.value.trim() || null, hours: h0, note: note.value.trim() || null, spots: Number(spots.value), due: due.value || null,
      crew: isNew ? chosen.slice(0, Number(spots.value)) : undefined, source: x ? { from: x.from, id: x.id } : null,
    };
    const res = await tmSave(p);
    if ('error' in res) return res.error;
    toast(isNew ? 'Ticket made. Notion is being updated.' : res.kept ? `Saved. ${res.kept} taken ${res.kept === 1 ? 'ticket stays' : 'tickets stay'}: unassign to drop it.` : 'Saved. Notion is being updated.');
    reload();
    return null;
  });
}

/** Assign: active people, best fit and free first (assign_picker). */
function pickSheet(r: TmRow, reload: () => void): void {
  const list = h('div', { class: 'gt-pick tm-pickl', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
  const dlg = sheetShell(`Who takes ${r.client ?? r.job}?`, [h('p', { class: 'meta muted' }, 'Free that day first. They get a notification and a Got it on Home.'), list], 'Close', async () => null);
  void assignPicker(r.id).then((rows) => {
    list.removeAttribute('aria-busy');
    if (!rows) { list.replaceChildren(h('p', { class: 'empty' }, "The team didn't load. Close and try again.")); return; }
    const free = (s: string) => (s === 'free' ? 0 : s === 'partial' ? 1 : s === 'none' || s === 'unset' ? 2 : 3);
    const sorted = rows.filter((p) => p.person_id !== r.person?.id).sort((a, b) => free(a.free) - free(b.free) || Number(!!a.clash) - Number(!!b.clash) || a.name.localeCompare(b.name));
    if (!sorted.length) { list.replaceChildren(h('p', { class: 'empty' }, 'Nobody else on the team.')); return; }
    list.replaceChildren(...sorted.map((p) => {
      const b = h('button', { type: 'button', class: 'gt-person' }, h('span', { class: 'gt-sw', 'aria-hidden': 'true' }), h('b', {}, p.name),
        p.clash ? h('span', { class: 'chip dg' }, 'Clash: ' + p.clash) : p.free === 'free' ? h('span', { class: 'chip ok' }, 'free') : p.free === 'busy' ? h('span', { class: 'chip wn' }, 'busy') : null) as HTMLButtonElement;
      tint(b, p.color);
      b.onclick = async () => {
        if (p.clash && !(await ask(`${first(p.name)} is on ${p.clash} then.`, 'Assign anyway'))) return;
        b.disabled = true;
        const [err, clash] = await tmAssign(r.id, p.person_id);
        if (err) { b.disabled = false; toast(err); return; }
        dlg.close();
        toast(`${first(p.name)} is on it${clash ? `. Clash: ${clash}` : ''}.`);
        reload();
      };
      return b;
    }));
  });
}

/** Remove: confirm with a reason; a shoot spot asks about the job's edit part. Undo for 5 s here, 24 h under Cancelled. */
function removeFlow(rows: TmRow[], all: TmRow[], reload: () => void): void {
  const live = rows.filter((r) => r.status !== 'cancelled' && r.status !== 'done');
  if (!live.length) return;
  const shootRows = live.filter((r) => r.part === 'shoot');
  // "Also remove the edit" only when one of these jobs has a live edit part that isn't picked already.
  const edits = all.filter((e) => e.part !== 'shoot' && !['cancelled', 'done'].includes(e.status)
    && shootRows.some((r) => r.group_id === e.group_id) && !live.includes(e));
  const why = h('input', { type: 'text', maxlength: '200', placeholder: 'Client cancelled, double booked…' }) as HTMLInputElement;
  const alsoEdit = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const name = live.length === 1 ? (live[0].client ?? live[0].job) : `${live.length} tickets`;
  const fields = [
    h('p', { class: 'meta muted' }, shootRows.length
      ? 'A shoot with no ticket left goes Cancelled in Notion. Anyone on it is told. Hours stay.'
      : 'Anyone on it is told. Hours stay.'),
    fld('Reason (optional)', why),
    edits.length ? h('label', { class: 'cbx' }, alsoEdit, edits.length === 1 ? 'Also remove the edit' : `Also remove the ${edits.length} edits`) : null,
  ];
  sheetShell(`Remove ${name}?`, fields, 'Remove', async () => {
    const ids = live.map((r) => r.id);
    const cards = ids.map((id) => document.getElementById('tm-' + id)).filter((x): x is HTMLElement => !!x);
    undoable(`Removed ${name}.`, {
      apply: () => cards.forEach((c) => { c.hidden = true; }),
      revert: () => cards.forEach((c) => { c.hidden = false; }),
      commit: async () => { const res = await tmRemove(ids, why.value.trim() || null, alsoEdit.checked); return 'error' in res ? res.error : null; },
      after: (err) => { if (!err) reload(); }, // undoable shows the error itself
    });
    return null;
  });
}
