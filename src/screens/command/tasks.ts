// Tasks: Your move (only Zuhayr can do these) and Claude's board. Your move groups Now / Soon /
// Later, or by due day (Overdue, Today, Tomorrow, This week, Later, No date) like the old to-do
// list. A tick moves the task to Done at once with Undo for 5 s; cc_task_done goes out after.
// Claude's board falls back to open handoffs until the Chief of Staff writes a board (0034).
import { h } from '../../lib/dom';
import { ccTaskDone, srcTip } from '../../lib/command';
import type { CcClaudeTask, CcMyTask } from '../../lib/command-types';
import { undoable } from '../../lib/undo';
import { day, plusDays } from '../../lib/when';
import { chips, none, section, skel, waiting, type CC, type Env } from './parts';

// Ticks made on this phone since the last load: id → done.
const ticked = new Map<string, boolean>();
let view: 'pri' | 'day' = 'pri';

export const isDone = (t: { key: string; done: boolean }) => ticked.get(t.key) ?? t.done;
export function settleTasks(d: CC): void {
  for (const t of d.tasks?.mine ?? []) if (ticked.get(t.key) === t.done) ticked.delete(t.key);
}

/** Tick or untick, with Undo. Shared with You today. */
export function tick(env: Env, t: { key: string; title: string }, done: boolean): void {
  undoable(done ? `Done: ${t.title}` : `Back on your list: ${t.title}`, {
    apply: () => { ticked.set(t.key, done); env.redraw(); },
    revert: () => { ticked.delete(t.key); env.redraw(); },
    commit: () => ccTaskDone(t.key, done),
    after: (err) => { if (!err) void env.reload(); },
  });
}

/** One task row: a 44px checkbox label, title, source · due · detail. */
export function taskRow(env: Env, t: Pick<CcMyTask, 'key' | 'title' | 'done'> & Partial<CcMyTask>): HTMLElement {
  const done = isDone(t);
  const box = h('input', { type: 'checkbox', 'aria-label': (done ? 'Not done: ' : 'Done: ') + t.title }) as HTMLInputElement;
  box.checked = done;
  box.addEventListener('change', () => tick(env, t, box.checked));
  const meta = [t.source, t.due ? day(t.due, env.today) : null, t.detail].filter(Boolean).join(' · ');
  const title = t.link && /^https:\/\//.test(t.link) ? h('a', { href: t.link, target: '_blank', rel: 'noopener' }, t.title) : h('span', {}, t.title);
  return h('li', { class: 'cc-task' + (done ? ' done' : '') }, h('label', {}, box, h('span', { class: 'cc-tt' }, title, meta ? h('small', {}, meta) : null)));
}

const BUCKETS: [string, string][] = [['overdue', 'Overdue'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', 'This week'], ['later', 'Later'], ['nodate', 'No date']];
function bucket(due: string | null, today: string): string {
  if (!due) return 'nodate';
  return due < today ? 'overdue' : due === today ? 'today' : due === plusDays(today, 1) ? 'tomorrow' : due <= plusDays(today, 7) ? 'week' : 'later';
}

function groups(rows: { name: string; items: HTMLElement[]; late?: boolean }[]): HTMLElement[] {
  return rows.filter((g) => g.items.length).flatMap((g) => [h('p', { class: 'cc-g' + (g.late ? ' late' : '') }, `${g.name} · ${g.items.length}`), h('ul', { class: 'cc-tasks' }, ...g.items)]);
}

function mine(env: Env, rows: CcMyTask[]): HTMLElement {
  const open = rows.filter((t) => !isDone(t)).sort((a, b) => a.pri - b.pri);
  const done = rows.filter(isDone);
  const byPri = () => groups([[1, 'Now'], [2, 'Soon'], [3, 'Later']].map(([p, name]) => ({ name: name as string, items: open.filter((t) => (p === 3 ? t.pri >= 3 : t.pri === p)).map((t) => taskRow(env, t)) })));
  const byDay = () => groups(BUCKETS.map(([k, name]) => ({ name, late: k === 'overdue', items: open.filter((t) => bucket(t.due, env.today) === k).map((t) => taskRow(env, t)) })));
  return h('div', { class: 'cc-card' },
    h('div', { class: 'cc-cardhead' }, h('p', { class: 'cc-l' }, `Your move · ${open.length} open`),
      chips([{ v: 'pri', label: 'Now / Soon / Later' }, { v: 'day', label: 'By day' }], view, (v) => { view = v as 'pri' | 'day'; env.redraw(); }, 'Group tasks')),
    ...(open.length ? (view === 'pri' ? byPri() : byDay()) : [none('All clear. Ask Claude for more.')]),
    done.length ? h('details', { class: 'fold' }, h('summary', {}, `Done · ${done.length}`), h('ul', { class: 'cc-tasks' }, ...done.map((t) => taskRow(env, t)))) : null);
}

function claude(rows: CcClaudeTask[], tip?: string): HTMLElement {
  // The fallback (open handoffs due) comes as plain to-dos: nothing being worked on or done.
  const handoffs = rows.length > 0 && rows.every((x) => x.status === 'todo');
  const by = (st: CcClaudeTask['status']) => {
    let r = rows.filter((x) => x.status === st);
    if (st === 'done') r = r.slice(0, 12);
    return r.map((x) => h('li', { class: 'cc-ctask ' + st },
      h('i', { class: 'cc-cdot', 'aria-hidden': 'true' }),
      h('span', { class: 'cc-tt' }, x.link && /^https:\/\//.test(x.link) ? h('a', { href: x.link, target: '_blank', rel: 'noopener' }, x.title) : h('span', {}, x.title),
        [x.owner, x.detail].filter(Boolean).length ? h('small', {}, [x.owner, x.detail].filter(Boolean).join(' · ')) : null)));
  };
  const out = handoffs ? groups([{ name: 'From open handoffs', items: by('todo') }])
    : groups([{ name: 'Working on', items: by('doing') }, { name: 'Up next', items: by('todo') }, { name: 'Done', items: by('done') }]);
  return h('div', { class: 'cc-card', title: tip }, h('p', { class: 'cc-l' }, "Claude's board"), ...(out.length ? out : [none('Nothing on the board.')]));
}

export function tasks(d: CC, env: Env): HTMLElement {
  if (!env.ready) return section('tasks', 'Tasks', null, skel());
  if (!d.tasks) return section('tasks', 'Tasks', null, waiting());
  const n = d.tasks.mine.filter((t) => !isDone(t)).length;
  return section('tasks', 'Tasks', n ? String(n) : null, h('div', { class: 'cc-two' }, mine(env, d.tasks.mine), claude(d.tasks.claude, srcTip(d.src?.board, "Claude's board"))));
}
