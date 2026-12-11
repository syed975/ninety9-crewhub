// Creative: Huzaifa's dashboard (Zuhayr can open it too). Edit queue, crew workload in
// hours, schedule for the next 30 days, creative crew requests with replies, and the
// deliverables tracker he runs.
//
// NO MONEY anywhere on this screen: no prices, rates, pay or invoices. Nothing here reads
// pay_rates or hours_pay, and RLS would return nothing to the partner if it did.
import { dot, h } from '../lib/dom';
import { listTickets, today } from '../lib/data';
import { listPeople } from '../lib/admin';
import {
  allNeeds, deliverables, editQueue, replyNeed, saveDeliverable, shootsBetween, updateQueueEdit, workload,
  type Deliverable, type Need, type QueueEdit,
} from '../lib/hub';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { needsYou, plural } from './needs';
import { when } from './tickets';
import { editStatus, shootStatus } from '../lib/status';

const STEPS = ['Not started', 'In progress', 'In review', 'Delivered'];
const D_STEPS = ['Not started', 'Shooting', 'Editing', 'In review', 'Revisions', 'Delivered'];
const D_TYPES = ['photo', 'video', 'live', 'edit', 'graphics', 'web', 'other'];
// Creative requests only. Gear, pay and time off stay with Zuhayr.
const CREATIVE_KINDS = ['Shoot details', 'Edit help', 'Other'];

export async function creativeScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  if (me.role === 'crew') return h('p', { class: 'empty' }, 'Creative is for Zuhayr and Huzaifa.');
  const t0 = today();
  const [queue, load, shoots, tickets, needs, items, people] = await Promise.all([
    editQueue(), workload(14), shootsBetween(t0, addDays(t0, 30)), listTickets(), allNeeds(), deliverables(), listPeople(),
  ]);
  const name = (id: string | null) => people.find((p) => p.id === id)?.name.split(' ')[0] ?? null;
  const act = async (fn: () => Promise<string | null>, ok: string) => refresh((await fn()) ?? ok);
  const select = (opts: string[], cur: string, aria: string, onchange: (v: string) => void) => {
    const s = h('select', { class: 'small', 'aria-label': aria }, ...opts.map((o) => {
      const el = h('option', { value: o }, editStatus(o)) as HTMLOptionElement; el.selected = o === cur; return el;
    })) as HTMLSelectElement;
    s.onchange = () => onchange(s.value);
    return s;
  };

  // Edit queue: step, holder, due, revisions. Approving and asking for changes happen on the
  // edit board (Edits tab, 0028), so the history and the editor's notification stay in one place.
  // The step picker here can't mark an edit Delivered (that needs the delivery link).
  const editRow = (e: QueueEdit) => {
    const due = h('input', { type: 'date', value: e.due ?? '', 'aria-label': 'Due for ' + e.project, class: 'small' }) as HTMLInputElement;
    due.onchange = () => act(() => updateQueueEdit(e.id, { due: due.value || null }), 'Due date saved.');
    const late = !!e.due && e.due < t0;
    return h('div', { class: 'job' },
      h('div', { class: 'row-line' }, h('b', {}, e.project), h('span', { class: 'meta muted' }, e.people?.name ?? '')),
      h('div', { class: 'meta muted' }, [e.client_name, e.due ? 'Due ' + shortDate(e.due) : 'No due date', `${e.revisions} revision${e.revisions === 1 ? '' : 's'}`].filter(Boolean).join(' · ')),
      late || e.changes_requested ? h('div', { class: 'actions mt8' },
        late ? h('span', { class: 'chip late' }, 'Late') : null,
        e.changes_requested ? h('span', { class: 'chip eb-flag' }, 'Changes requested') : null) : null,
      h('div', { class: 'actions mt8' },
        select(STEPS.filter((s) => s !== 'Delivered'), e.status, 'Step for ' + e.project, (v) => act(() => updateQueueEdit(e.id, { status: v }), `${e.project}: ${editStatus(v)}`)),
        due,
        h('button', { type: 'button', class: e.status === 'In review' ? 'btn small primary' : 'btn small',
          onclick: (() => ctx.go('edits', e.status === 'In review' ? 'review' : undefined)) as EventListener },
          e.status === 'In review' ? 'Review' : 'Open board')));
  };

  // Schedule: Confirmed = Scheduled in Notion, Inquiry = Tentative (src/lib/status.ts).
  const crewOn = (shootId: string, crewIds: string[]) => {
    const held = tickets.filter((t) => t.shoot_id === shootId && t.part === 'shoot' && t.person_id).map((t) => name(t.person_id));
    return [...new Set([...held, ...crewIds.map(name)].filter(Boolean))].join(', ');
  };

  // Requests: reply and close.
  const needRow = (n: Need) => {
    const ta = h('input', { placeholder: 'Reply', 'aria-label': 'Reply to ' + (n.people?.name ?? 'request'), value: n.reply ?? '' }) as HTMLInputElement;
    return h('div', { class: 'job' },
      h('div', { class: 'row-line' }, h('b', {}, n.kind), h('span', { class: 'meta muted' }, `${n.people?.name ?? ''} · ${shortDate(n.created_at)}`)),
      h('p', {}, n.body),
      h('div', { class: 'actions' }, ta,
        h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => replyNeed(n.id, ta.value, false, me.id), 'Reply sent.')) as EventListener }, 'Reply'),
        h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => replyNeed(n.id, ta.value, true, me.id), 'Closed.')) as EventListener }, 'Reply and close')));
  };

  // Deliverables: edit in place; add a new one at the bottom.
  const crewOpts = people.filter((p) => p.active);
  const holderSel = (cur: string | null, aria: string) => {
    const s = h('select', { class: 'small', 'aria-label': aria }, h('option', { value: '' }, 'No one'),
      ...crewOpts.map((p) => { const o = h('option', { value: p.id }, p.name) as HTMLOptionElement; o.selected = p.id === cur; return o; })) as HTMLSelectElement;
    return s;
  };
  const delivRow = (d: Deliverable) => {
    const holder = holderSel(d.holder_id, 'Holder for ' + d.project);
    holder.onchange = () => act(() => saveDeliverable({ id: d.id, holder_id: holder.value || null }, me.id), 'Holder saved.');
    const due = h('input', { type: 'date', value: d.due ?? '', class: 'small', 'aria-label': 'Due for ' + d.project }) as HTMLInputElement;
    due.onchange = () => act(() => saveDeliverable({ id: d.id, due: due.value || null }, me.id), 'Due date saved.');
    const notes = h('input', { placeholder: 'Notes', value: d.notes ?? '', 'aria-label': 'Notes for ' + d.project }) as HTMLInputElement;
    notes.onchange = () => act(() => saveDeliverable({ id: d.id, notes: notes.value.trim() || null }, me.id), 'Notes saved.');
    return h('div', { class: 'job' + (d.step === 'Delivered' ? ' off' : '') },
      h('div', { class: 'row-line' }, h('b', {}, `${d.project}${d.deliverable ? ' · ' + d.deliverable : ''}`), h('span', { class: 'chip' }, d.type)),
      h('div', { class: 'meta muted' }, d.client ?? 'No client'),
      h('div', { class: 'actions mt8' },
        select(D_STEPS, d.step, 'Step for ' + d.project, (v) => act(() => saveDeliverable({ id: d.id, step: v }, me.id), `${d.project}: ${v}`)),
        holder, due),
      h('div', { class: 'mt8' }, notes));
  };
  const addForm = (() => {
    const inp = (ph: string) => h('input', { placeholder: ph, 'aria-label': ph }) as HTMLInputElement;
    const client = inp('Client'), project = inp('Project'), what = inp('Deliverable (e.g. 60s reel)');
    const type = h('select', { 'aria-label': 'Type' }, ...D_TYPES.map((t) => h('option', { value: t }, t))) as HTMLSelectElement;
    const holder = holderSel(null, 'Holder');
    const due = h('input', { type: 'date', 'aria-label': 'Due' }) as HTMLInputElement;
    return h('div', { class: 'stack mt10' }, h('div', { class: 'grid2' }, client, project), what, h('div', { class: 'grid2' }, type, holder), due,
      h('button', { type: 'button', class: 'btn primary', onclick: (() => {
        if (!project.value.trim()) return refresh('Add the project name.');
        void act(() => saveDeliverable({ client: client.value.trim() || null, project: project.value.trim(), deliverable: what.value.trim() || null,
          type: type.value, holder_id: holder.value || null, due: due.value || null }, me.id), 'Deliverable added.');
      }) as EventListener }, 'Add deliverable'));
  })();

  const creativeNeeds = needs.filter((n) => n.status === 'open' && CREATIVE_KINDS.includes(n.kind));
  const openItems = items.filter((d) => d.step !== 'Delivered');
  const doneItems = items.filter((d) => d.step === 'Delivered').slice(0, 10);

  // Needs you: edits due in 3 days (or late), deliverables back for revisions, open creative requests.
  const soon = queue.filter((e) => e.due && e.due <= addDays(t0, 3));
  const revisions = openItems.filter((d) => d.step === 'Revisions');
  return h('div', {},
    needsYou([
      { n: soon.length, text: `${plural(soon.length, 'edit')} due in the next 3 days`, go: () => ctx.go('creative', 'queue') },
      { n: revisions.length, text: `${plural(revisions.length, 'deliverable')} in revisions`, go: () => ctx.go('creative', 'deliverables') },
      { n: creativeNeeds.length, text: `creative ${plural(creativeNeeds.length, 'request')} open`, go: () => ctx.go('creative', 'requests') },
    ]),

    h('div', { class: 'section', id: 'sec-queue' }, h('h3', {}, `Edit queue (${queue.length})`),
      queue.length ? h('div', { class: 'list' }, ...queue.map(editRow)) : h('p', { class: 'empty' }, 'No edits in progress.')),

    h('div', { class: 'section' }, h('h3', {}, 'Crew workload, next 14 days (hours)'),
      load.length ? h('div', { class: 'list' }, ...load.map((w) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, dot(w.color), ' ', w.name),
          h('div', { class: 'meta' }, w.next_day ? 'Next: ' + when({ day: w.next_day, due: null, start_time: w.next_time, end_time: null }) : 'Nothing booked')),
        h('span', { class: 'chip on' }, `${Number(w.booked)}h booked`),
        Number(w.quoted) ? h('span', { class: 'chip' }, `${Number(w.quoted)}h quoted`) : null)))
        : h('p', { class: 'empty' }, 'No crew yet.')),

    h('div', { class: 'section' }, h('h3', {}, 'Schedule, next 30 days'),
      shoots.length ? h('div', { class: 'list' }, ...shoots.map((s) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, s.title),
          h('div', { class: 'meta' }, [when({ day: s.day, due: null, start_time: s.start_time, end_time: null }), s.kind, s.place, crewOn(s.id, s.crew_ids)].filter(Boolean).join(' · '))),
        h('span', { class: s.status === 'tentative' ? 'chip' : 'chip on' }, shootStatus(s.status, s.crew_ids.length > 0)))))
        : h('p', { class: 'empty' }, 'No shoots in the next 30 days.')),

    h('div', { class: 'section', id: 'sec-requests' }, h('h3', {}, 'Creative requests'),
      creativeNeeds.length ? h('div', { class: 'list' }, ...creativeNeeds.map(needRow)) : h('p', { class: 'empty' }, 'No open creative requests.')),

    h('div', { class: 'section', id: 'sec-deliverables' }, h('h3', {}, `Deliverables (${openItems.length} open)`),
      openItems.length ? h('div', { class: 'list' }, ...openItems.map(delivRow)) : h('p', { class: 'empty' }, 'Nothing open.'),
      addForm,
      doneItems.length ? h('div', { class: 'list mt10' }, h('h3', {}, 'Delivered'), ...doneItems.map(delivRow)) : null),
  );
}

function addDays(d: string, n: number): string { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); }
