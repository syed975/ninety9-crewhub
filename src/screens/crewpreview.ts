// "Test run as crew" (v1 parity, Zuhayr only, on Command): a read-only preview of a crew
// member's Home. It draws the real crew Home frame (homeframe.ts) from a HomeData in the crew
// payload shape, filled with TEST data, under that person's name. Nothing is read from or
// sent to the server for them, and the preview is inert (no taps), so it can't act as them.
import { h } from '../lib/dom';
import type { HomeData } from '../lib/home';
import type { Task } from '../lib/tasks';
import { plusDays, todayCentral } from '../lib/when';
import type { Ctx } from '../modules/types';
import { frame } from './homeframe';
import '../styles/field.css';
import '../styles/tasks.css';

type Person = { id: string; name: string; role: string; active: boolean };

/** The crew payload shape (home_dashboard + home_frame + tasks) with test data only. */
export function testCrewHome(p: { id: string; name: string }, today = todayCentral()): HomeData {
  const d = (n: number) => plusDays(today, n);
  const task: Task = { id: 'test-task', title: 'Test task: pick up the gimbal', note: 'Test data', person_id: p.id, due: d(1), status: 'open', done_at: null, created_by: null, created_at: new Date().toISOString() };
  return {
    v: 1, at: new Date().toISOString(), today, role: 'crew', first: p.name.split(' ')[0], editor: false, pay: false, color: null, layout: null,
    inbox: { unread: 1, latest: [] },
    next: { shoot_id: 'test-shoot', ticket_id: 'test-ticket', title: `Test ticket: ${p.name}`, day: d(2), start_time: '6 PM', end_time: '9 PM',
      call_time: '5:30 PM', place: 'Frisco', starts_at: null, is_today: false, checked_in_at: null, crew: ['Zuhayr'] },
    clock: null,
    offers: [{ offer_id: 'test-offer', shoot_id: null, title: 'Test offer: event photos', part: 'shoot', kind: 'Photo', day: d(4), start_time: '1 PM', place: 'Plano', offered_by: 'Zuhayr' }],
    edits: { n: 0, late: 0, list: [] },
    jobs: { n: 1, groups: 1, list: [{ ticket_id: 'test-job', group_id: 'test-group', clash: null, shoot_id: null, part: 'shoot', kind: 'Video', title: 'Test job: promo shoot', day: d(5), due: null, start_time: '10 AM', place: 'Allen', est_hours: 3 }] },
    posts: { unseen: 0, list: [] },
    frame: { v: 1, strip: Array.from({ length: 7 }, (_, i) => ({ day: d(i), n: i === 2 ? 1 : 0 })), avail: true,
      mine: { shoot_id: 'test-shoot', shots: 6, hours: 3, answer: null, uploaded: false, logged: false } },
    folders: {},
    tasks: [task],
  };
}

/** Command block: pick a crew member, see their Home with test data. */
export function testRunBlock(ctx: Ctx, people: Person[]): HTMLElement {
  const crew = people.filter((p) => p.active && p.role === 'crew');
  const pick = h('select', { 'aria-label': 'Crew member' }, ...crew.map((p) => h('option', { value: p.id }, p.name))) as HTMLSelectElement;
  const btn = h('button', { type: 'button', class: 'btn small', onclick: (() => {
    const p = crew.find((x) => x.id === pick.value);
    if (p) preview(ctx, p);
  }) as EventListener }, 'Test run as crew');
  if (!crew.length) return h('p', { class: 'empty' }, 'No crew yet. Add people on the People page.');
  return h('div', { class: 'stack' }, h('p', { class: 'meta muted' }, 'See a crew member\'s Home with test data. Read only; nothing is sent as them.'),
    h('div', { class: 'actions' }, pick, btn));
}

function preview(ctx: Ctx, p: { id: string; name: string }): void {
  const fake: Ctx = { ...ctx, me: { ...ctx.me, id: p.id, name: p.name, role: 'crew' } };
  const noop = async () => {};
  const body = h('div', { class: 'home preview-home', inert: true }, frame(testCrewHome(p), fake, noop, false));
  const close = h('button', { type: 'button', class: 'btn' }, 'Close') as HTMLButtonElement;
  const dlg = h('dialog', { class: 'sheet task-sheet preview-sheet', 'aria-label': `Test run as ${p.name}` },
    h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }),
      h('p', { class: 'ask-q' }, `Test run: ${p.name.split(' ')[0]}'s Home`),
      h('p', { class: 'meta muted' }, 'Test data, read only.'),
      body, h('div', { class: 'stack mt10' }, close))) as HTMLDialogElement;
  close.onclick = () => dlg.close();
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
