// Availability (F27): the next 14 days, fast on a phone.
//   * Each day is three blocks (Morning 8–12, Afternoon 12–5, Evening 5–11). Tap a block:
//     not set → free → busy → not set. Drag across blocks to paint them the same. "By hour"
//     opens that day's hours for the odd case.
//   * Quick fill: Same as last week, Weekdays after 5 PM + weekends, Clear. They only fill
//     the screen; nothing is sent until Save.
//   * Free for: Shoots and edits, or Edits only (availability.mode). Zuhayr's assign picker
//     shows "Edits only that day" for the second.
//   * One Save for every change, with the count of days changed and the saved time after.
// Times are Central. Days are Central dates (todayCentral), not the phone's UTC date.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { BLOCKS, HOURS, blockState, eveningsWeekends, freeHours, hourLabel, loadAvail, nextState, paint, runs, saveAvail, sameAsLastWeek,
  type DayAvail, type Mode, type Slot } from '../lib/crewflow';
import { clock, dayLong, plusDays, todayCentral, weekday } from '../lib/when';
import { toast } from '../lib/undo';
import { ask } from '../lib/ask';
import '../styles/crewflow.css';

let savedAt: number | null = null; // shown as "Saved 5:42 PM" after a save, while the app is open
// One window listener for the end of a drag, pointed at the grid on screen now (redraws don't add more).
let endPaint: () => void = () => {};
window.addEventListener('pointerup', () => endPaint());
window.addEventListener('pointercancel', () => endPaint());

export async function availabilityScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const t0 = todayCentral();
  const days = Array.from({ length: 14 }, (_, i) => plusDays(t0, i));
  // A week back too, for Same as last week.
  const saved = await loadAvail(me.id, plusDays(t0, -7), days[13]);
  if (!saved) return h('div', {}, h('h2', {}, 'Availability'), h('p', { class: 'empty' }, "Availability didn't load. Pull down to try again."));

  const draft: Record<string, DayAvail> = {};
  const cur = (d: string): DayAvail => draft[d] ?? saved[d] ?? { slots: {}, mode: 'shoot' };
  let mode: Mode = days.filter((d) => saved[d]?.mode === 'edit').length > days.filter((d) => saved[d] && saved[d].mode !== 'edit').length ? 'edit' : 'shoot';

  // ------------------------------------------------------------ status + save bar
  const status = h('p', { class: 'av2-status' });
  const save = h('button', { type: 'button', class: 'btn primary big', disabled: true }, 'Save') as HTMLButtonElement;
  const changed = () => days.filter((d) => draft[d] && JSON.stringify(draft[d]) !== JSON.stringify(saved[d] ?? { slots: {}, mode: 'shoot' }));
  const monday = days.find((d, i) => i > 0 && weekday(d) === 'Mon') ?? days[7];
  const nextWeek = Array.from({ length: 7 }, (_, i) => plusDays(monday, i));
  const sync = () => {
    const n = changed().length;
    save.disabled = n === 0;
    save.textContent = n ? `Save ${n} ${n === 1 ? 'day' : 'days'}` : 'Save';
    const set = nextWeek.filter((d) => freeHours(cur(d)).length).length;
    status.className = 'av2-status ' + (n ? 'wn' : set ? 'ok' : 'dg');
    status.textContent = n ? 'Not saved yet. Nobody sees changes until you tap Save.'
      : set ? `Saved${savedAt ? ' ' + clock(savedAt) : ''}. Next week: free ${set} of 7 days.`
        : 'Next week is empty. Zuhayr gives shoots to people who are free, so set it now.';
  };
  save.onclick = async () => {
    const list = changed();
    save.disabled = true;
    save.textContent = 'Saving';
    const err = await saveAvail(me.id, Object.fromEntries(list.map((d) => [d, draft[d]])));
    if (err) { toast(err); sync(); return; }
    savedAt = Date.now();
    refresh(`Saved ${list.length} ${list.length === 1 ? 'day' : 'days'}.`);
  };

  // ------------------------------------------------------------ day rows
  const rows = new Map<string, () => void>(); // day → redraw its classes
  const set = (d: string, hours: number[], v: Slot | '') => {
    draft[d] = { slots: paint(cur(d).slots, hours, v), mode };
    rows.get(d)?.();
    sync();
  };

  // Drag painting: the first tap decides the state, every block or hour passed over gets it.
  let painting: Slot | '' | null = null;
  const target = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-day][data-hours]');
  const hoursOf = (el: HTMLElement) => el.dataset.hours!.split(',').map(Number);
  const down = (e: PointerEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-day][data-hours]');
    if (!el) return;
    const d = el.dataset.day!;
    painting = nextState(blockState(cur(d).slots, hoursOf(el)));
    set(d, hoursOf(el), painting);
    el.dataset.done = '1';
  };
  const move = (e: PointerEvent) => {
    if (painting === null) return;
    const el = target(e.clientX, e.clientY);
    if (!el || el.dataset.done) return;
    el.dataset.done = '1';
    set(el.dataset.day!, hoursOf(el), painting);
  };
  const up = () => { painting = null; grid.querySelectorAll<HTMLElement>('[data-done]').forEach((x) => delete x.dataset.done); };

  const cell = (d: string, hours: number[], label: string, cls: string) => {
    const b = h('button', { type: 'button', class: cls, 'data-day': d, 'data-hours': hours.join(',') }, label) as HTMLButtonElement;
    // Keyboard (Enter / Space) gives a click with detail 0; pointer taps are handled on pointerdown.
    b.addEventListener('click', (e) => { if ((e as MouseEvent).detail === 0) set(d, hours, nextState(blockState(cur(d).slots, hours))); });
    return b;
  };

  const dayRow = (d: string) => {
    const sum = h('span', { class: 'av2-sum' });
    const blocks = BLOCKS.map((b) => cell(d, b.hours, b.label, 'av2-b'));
    const hrs = HOURS.map((x) => cell(d, [x], hourLabel(x), 'av2-h'));
    const all = h('button', { type: 'button', class: 'btn small av2-all' }, 'All day') as HTMLButtonElement;
    all.onclick = () => set(d, HOURS, blockState(cur(d).slots, HOURS) === 'free' ? '' : 'free');
    const draw = () => {
      const a = cur(d);
      blocks.forEach((b, i) => {
        const s = blockState(a.slots, BLOCKS[i].hours);
        b.className = 'av2-b ' + s;
        b.setAttribute('aria-label', `${dayLong(d)} ${BLOCKS[i].label}: ${s === 'mixed' ? 'some hours set' : s || 'not set'}`);
      });
      hrs.forEach((b, i) => {
        const s = a.slots[String(HOURS[i])] ?? '';
        b.className = 'av2-h ' + s;
        b.setAttribute('aria-label', `${dayLong(d)} ${hourLabel(HOURS[i])}: ${s || 'not set'}`);
      });
      const fr = freeHours(a);
      const busy = Object.values(a.slots).filter((v) => v === 'busy').length;
      sum.textContent = fr.length ? 'Free ' + runs(fr) : busy ? 'Busy' : 'Not set';
      sum.className = 'av2-sum ' + (fr.length ? 'ok' : busy ? 'dg' : 'faint');
      all.textContent = blockState(a.slots, HOURS) === 'free' ? 'Clear day' : 'All day';
    };
    rows.set(d, draw);
    draw();
    return h('div', { class: 'av2-day' + (d === t0 ? ' today' : ''), id: 'av-' + d },
      h('div', { class: 'av2-head' }, h('b', {}, d === t0 ? 'Today' : dayLong(d)), sum, all),
      h('div', { class: 'av2-blocks' }, ...blocks),
      h('details', { class: 'av2-more' }, h('summary', { class: 'linkbtn' }, 'By hour'), h('div', { class: 'av2-hours' }, ...hrs)));
  };

  const week = (label: string, list: string[]) => h('section', { class: 'av2-week' }, h('h3', {}, label), ...list.map(dayRow));
  // Calendar weeks (Mon–Sun), so "Next week" here is the same week the status line and the
  // Sunday reminder mean.
  const groups: string[][] = [];
  for (const d of days) { if (!groups.length || weekday(d) === 'Mon') groups.push([]); groups[groups.length - 1].push(d); }
  const name = (g: string[], i: number) => (i === 0 ? 'This week' : g[0] === monday ? 'Next week' : `Week of ${dayLong(g[0])}`);
  const grid = h('div', { class: 'av2-grid' }, ...groups.map((g, i) => week(name(g, i), g)));
  grid.addEventListener('pointerdown', down);
  grid.addEventListener('pointermove', move);
  endPaint = up;

  // ------------------------------------------------------------ quick fill + mode
  const fill = (next: Record<string, DayAvail>, msg: string) => {
    for (const [d, a] of Object.entries(next)) { draft[d] = { ...a, mode }; rows.get(d)?.(); }
    sync();
    toast(msg);
  };
  const last = () => {
    const next = sameAsLastWeek(days, (d) => saved[d], (d) => plusDays(d, -7));
    if (!Object.keys(next).length) { toast('Nothing set last week to copy.'); return; }
    fill(next, 'Copied last week. Check it, then Save.');
  };
  const evenings = () => fill(Object.fromEntries(days.map((d) => [d, { slots: eveningsWeekends(d), mode }])), 'Filled in. Check it, then Save.');
  const clear = async () => {
    if (!(await ask('Clear all 14 days?', 'Clear', 'Only on this screen until you tap Save.'))) return;
    fill(Object.fromEntries(days.map((d) => [d, { slots: {}, mode }])), 'Cleared. Tap Save to keep it.');
  };
  const modeBtn = (m: Mode, label: string) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(mode === m), class: 'chip tap' + (mode === m ? ' on' : ''),
    onclick: ((e: Event) => {
      mode = m;
      (e.currentTarget as HTMLElement).parentElement!.querySelectorAll('button').forEach((b) => { const on = b === e.currentTarget; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
      for (const d of days) draft[d] = { ...cur(d), mode };
      sync();
    }) as EventListener }, label);

  sync();
  return h('div', { class: 'av2' },
    h('h2', {}, 'Availability'),
    h('p', { class: 'muted' }, 'Tap a block once for free, twice for busy. Drag across to do several. Times are Central.'),
    status,
    h('div', { class: 'av2-quick' },
      h('button', { type: 'button', class: 'btn small', onclick: last as EventListener }, 'Same as last week'),
      h('button', { type: 'button', class: 'btn small', onclick: evenings as EventListener }, 'Weekdays after 5 PM, weekends'),
      h('button', { type: 'button', class: 'btn small', onclick: (() => void clear()) as EventListener }, 'Clear')),
    h('div', { class: 'av2-mode', role: 'radiogroup', 'aria-label': 'Free for' }, h('span', { class: 'meta' }, 'Free for'),
      modeBtn('shoot', 'Shoots and edits'), modeBtn('edit', 'Edits only')),
    h('p', { class: 'av-key', 'aria-hidden': 'true' }, h('span', { class: 'av-sw free' }), 'Free', h('span', { class: 'av-sw busy' }), 'Busy', h('span', { class: 'av-sw' }), 'Not set'),
    grid,
    h('div', { class: 'av2-save' }, save));
}
