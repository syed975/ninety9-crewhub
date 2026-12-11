// You today: today's lift (Upper / Lower / Rest from the brain; tap if the split moved, kept on
// this phone), Frisco weather, what's on you, and personal to-dos (tick with Undo, add one).
import { h } from '../../lib/dom';
import { ccPersonalTodo } from '../../lib/command';
import { toast } from '../../lib/undo';
import { list, section, skel, type CC, type Env } from './parts';
import { isDone, taskRow } from './tasks';

const SPLIT = ['Upper', 'Lower', 'Rest'];
const SKEY = 'slate-cc-lift-shift';
function shift(): number { try { return Number(localStorage.getItem(SKEY)) || 0; } catch { return 0; } }
/** The brain's lift, moved by however many days he tapped on this phone. */
const moved = (v: string) => (SPLIT.includes(v) ? SPLIT[(SPLIT.indexOf(v) + shift()) % 3] : v);

export function you(d: CC, env: Env): HTMLElement {
  if (!env.ready) return section('you', 'You today', null, skel(3));
  const y = d.you;
  const w = y?.weather;
  const mine = d.tasks?.mine.filter((t) => !isDone(t)) ?? null;
  const row = (k: string, v: Node | string) => h('p', { class: 'cc-you' }, h('span', {}, k), h('b', {}, v));

  const input = h('input', { type: 'text', maxlength: '140', enterkeyhint: 'done', autocapitalize: 'sentences', 'aria-label': 'Add a personal to-do', placeholder: 'Add a personal to-do' }) as HTMLInputElement;
  const add = async (e: Event) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) { input.focus(); return; }
    const { error } = await ccPersonalTodo(v);
    if (error) { toast(error); return; }
    input.value = '';
    toast('Added.');
    void env.reload();
  };

  return section('you', 'You today', null,
    h('div', { class: 'cc-card' },
      row('Lift', y ? h('button', {
        type: 'button', class: 'linkbtn cc-lift', title: 'Tap if the split moved',
        'aria-label': `Today's lift: ${moved(y.lift.today)}. Tomorrow: ${moved(y.lift.tomorrow)}. Tap to move the split by a day.`,
        onclick: (() => { try { localStorage.setItem(SKEY, String((shift() + 1) % 3)); } catch { /* private mode */ } env.redraw(); }) as EventListener,
      }, `${moved(y.lift.today)} · tomorrow ${moved(y.lift.tomorrow)}`) : 'Waiting for sync'),
      row('Frisco', w ? `${w.high}° / ${w.low}° · ${w.cond.replace('_', ' ')}${w.rain ? ` · ${w.rain}% rain` : ''}` : 'Waiting for sync'),
      row('On you', mine ? `${mine.length} to-dos · ${mine.filter((t) => t.pri === 1).length} now` : 'Waiting for sync'),
      list(env, y?.todos.filter((t) => !isDone(t)), 'No personal to-dos.', (r) => h('ul', { class: 'cc-tasks' }, ...r.slice(0, 8).map((t) => taskRow(env, { ...t, source: 'Personal' })))),
      h('form', { class: 'cc-other', onsubmit: add as EventListener }, input, h('button', { type: 'submit', class: 'btn small primary' }, 'Add'))));
}
