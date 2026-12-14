// Crew tasks (0036) on screen:
//   myTasks()    the signed-in person's tasks (Jobs → Open, top). Done is undoable (5 s).
//   teamTasks()  Zuhayr / Huzaifa: every task they can see, late first, with "New task".
//   newTaskSheet() the New task sheet: title, who, due, note.
// Home draws its own rows from the same data (homeframe.ts).
import { h } from '../lib/dom';
import { addTask, cancelTask, isLate, setTaskDone, type Task } from '../lib/tasks';
import { day, todayCentral } from '../lib/when';
import { undoable } from '../lib/undo';
import { ask } from '../lib/ask';
import type { Ctx } from '../modules/types';
import { openLink } from './upload';
import { withMegaNote } from './megastep';
import '../styles/field.css';
import '../styles/tasks.css';

type Person = { id: string; name: string };

/** "Late · Dec 9", "Today", "Tomorrow", "Fri, Dec 12", or "No due date". */
export function dueLabel(t: Pick<Task, 'due' | 'status'>, today = todayCentral()): [string, 'dg' | 'wn' | 'in' | 'ok'] {
  if (t.status === 'done') return ['Done', 'ok'];
  if (!t.due) return ['No due date', 'in'];
  if (t.due < today) return ['Late · ' + day(t.due, today), 'dg'];
  if (t.due === today) return ['Today', 'wn'];
  return [day(t.due, today), 'in'];
}

/** Tick Done now, send in 5 s unless Undo (src/lib/undo.ts). */
export function doneLater(ctx: Ctx, btn: HTMLButtonElement, row: HTMLElement, t: Task): void {
  btn.disabled = true;
  undoable(`Done: ${t.title}`, {
    apply: () => { row.hidden = true; },
    revert: () => { row.hidden = false; btn.disabled = false; },
    commit: () => setTaskDone(t.id, true),
    after: (err) => { if (!err) ctx.refresh(); },
  });
}

function taskRow(t: Task, today: string, extra: (HTMLElement | null)[], who?: string): HTMLElement {
  const [label, tone] = dueLabel(t, today);
  return h('div', { class: 'job task' + (t.status === 'done' ? ' is-done' : ''), 'data-task': t.id },
    h('div', { class: 'row-line' }, h('b', {}, t.title), h('span', { class: `chip ${tone}` }, label)),
    who ? h('div', { class: 'meta muted' }, who) : null,
    t.note ? h('p', { class: 'muted task-note' }, t.note) : null,
    extra.some(Boolean) ? h('div', { class: 'actions' }, ...extra) : null);
}

/** My tasks, open first. Null when I have none (the section isn't drawn). */
export function myTasks(ctx: Ctx, tasks: Task[], folders?: Map<string, { folder_url: string | null }>): HTMLElement | null {
  const today = todayCentral();
  const mine = tasks.filter((t) => t.person_id === ctx.me.id)
    .sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open') || (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  if (!mine.length) return null;
  return h('section', { class: 'tasks', id: 'tasks-mine' },
    h('h3', {}, 'My tasks'),
    h('div', { class: 'list' }, ...mine.map((t) => {
      const link = withMegaNote(openLink(folders?.get(t.id)?.folder_url, 'Open folder')); // note: needs the MEGA share (0043)
      if (t.status !== 'open') return taskRow(t, today, [link]);
      const btn = h('button', { type: 'button', class: 'btn small' }, 'Done') as HTMLButtonElement;
      const row = taskRow(t, today, [btn, link]);
      btn.onclick = () => doneLater(ctx, btn, row, t);
      return row;
    })));
}

/** Zuhayr / Huzaifa: every task, late first, then open by due date, then done this week. */
export function teamTasks(ctx: Ctx, tasks: Task[] | null, people: Person[], folders?: Map<string, { folder_url: string | null; folder_name: string | null }>): HTMLElement {
  const today = todayCentral();
  const newBtn = h('button', { type: 'button', class: 'btn small primary', onclick: (() => newTaskSheet(ctx, people)) as EventListener }, 'New task');
  const head = h('div', { class: 'row-line' }, h('h3', {}, 'Tasks'), newBtn);
  if (!tasks) return h('section', { class: 'tasks', id: 'sec-tasks' }, head, h('p', { class: 'empty' }, "Tasks didn't load. Pull down to try again."));
  const rank = (t: Task) => (isLate(t, today) ? 0 : t.status === 'open' ? 1 : 2);
  const list = [...tasks].sort((a, b) => rank(a) - rank(b) || (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  const late = list.filter((t) => isLate(t, today)).length;
  const done = list.filter((t) => t.status === 'done').length;
  const sum = h('p', { class: 'meta muted' }, [`${list.length - done} open`, late ? `${late} late` : null, done ? `${done} done this week` : null].filter(Boolean).join(' · '));
  if (!list.length) {
    return h('section', { class: 'tasks', id: 'sec-tasks' }, head,
      h('p', { class: 'empty' }, 'No tasks. Use New task for work that isn\'t a shoot, like picking up gear.'));
  }
  return h('section', { class: 'tasks', id: 'sec-tasks' }, head, sum,
    h('div', { class: 'list' }, ...list.map((t) => {
      const who = t.who?.name ?? people.find((p) => p.id === t.person_id)?.name ?? 'Someone';
      const off = t.status === 'open' ? h('button', { type: 'button', class: 'btn small', onclick: (async (e: Event) => {
        const b = e.currentTarget as HTMLButtonElement;
        if (!(await ask('Take this task off?', 'Take it off', `${who} won't see it anymore.`))) return;
        b.disabled = true;
        const err = await cancelTask(t.id);
        ctx.refresh(err ?? 'Task taken off.');
      }) as EventListener }, 'Take off') : null;
      const f = folders?.get(t.id);
      const row = taskRow(t, today, [off, openLink(f?.folder_url, 'Open folder')], who);
      if (t.needs_folder && !f?.folder_url) row.append(h('p', { class: 'meta muted' }, 'Folder in _Tasks is made within a few minutes.'));
      return row;
    })));
}

/** The New task sheet. Saves, closes and redraws with "Sent to <name>." */
export function newTaskSheet(ctx: Ctx, people: Person[]): void {
  const title = h('input', { type: 'text', maxlength: '120', placeholder: 'What needs doing', 'aria-label': 'Task' }) as HTMLInputElement;
  const who = h('select', { 'aria-label': 'Who' }, h('option', { value: '' }, 'Pick someone'),
    ...people.map((p) => h('option', { value: p.id }, p.name))) as HTMLSelectElement;
  const due = h('input', { type: 'date', 'aria-label': 'Due', min: todayCentral() }) as HTMLInputElement;
  const note = h('textarea', { rows: '3', maxlength: '1000', placeholder: 'Anything they need to know', 'aria-label': 'Note' }) as HTMLTextAreaElement;
  // Zuhayr only: a MEGA folder for it in /Ninety9 Crew/_Tasks (0036).
  const folder = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const folderRow = ctx.me.role === 'owner' ? h('label', { class: 'cbx' }, folder, 'Needs a folder') : null;
  const msg = h('p', { class: 'msg', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn primary big' }, 'Send task') as HTMLButtonElement;
  const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel') as HTMLButtonElement;
  const field = (label: string, el: HTMLElement) => h('label', { class: 'tfield' }, h('span', { class: 'klbl' }, label), el);
  const dlg = h('dialog', { class: 'sheet task-sheet', 'aria-label': 'New task' },
    h('div', { class: 'sheet-body' },
      h('div', { class: 'grip', 'aria-hidden': 'true' }),
      h('p', { class: 'ask-q' }, 'New task'),
      h('div', { class: 'stack' }, field('Task', title), field('Who', who), field('Due', due), field('Note', note), folderRow),
      msg,
      h('div', { class: 'stack mt10' }, save, cancel))) as HTMLDialogElement;
  const err = (m: string) => { msg.className = 'msg err'; msg.textContent = m; };
  save.onclick = async () => {
    if (!title.value.trim()) return err('Say what the task is.');
    if (!who.value) return err('Pick who it\'s for.');
    save.disabled = true;
    const e = await addTask({ title: title.value.trim(), person_id: who.value, due: due.value || null, note: note.value.trim() || null, needs_folder: folder.checked }, ctx.me.id);
    if (e) { save.disabled = false; return err(e); }
    const name = people.find((p) => p.id === who.value)?.name.split(' ')[0] ?? 'them';
    dlg.close();
    ctx.refresh(`Sent to ${name}.`);
  };
  cancel.onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  title.focus();
}
