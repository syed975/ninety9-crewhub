// Office (owner only): the brain, read in the app. Four parts on one page, with jump chips:
//   Today      Zuhayr's tasks with a check box (stored in office_task_done) + Claude's, read only
//   Decisions  each waiting decision with its one-tap options (stored in office_answers)
//   Handoffs   open handoffs, filter by role, due dates highlighted (read only)
//   Chats      each chat's last log line and time, and when the brain last synced
// Data: the brain_snapshot row, refreshed hourly (8 AM–11 PM) by brain-sync.yml when the brain changed, which
// also copies ticks and answers back to the brain so the Chief of Staff gets them.
import '../styles/office.css';
import { h } from '../lib/dom';
import { answers, saveAnswer, setTick, snapshot, ticks, TEST_APP, type Answer, type OChat, type ODecision, type OHandoff, type OTask, type SnapRow } from '../lib/office';
import type { Ctx } from '../modules/types';
import { dateTime, shortDate } from './fmt';

// Filter and open "Change" boxes survive redraws for this session only.
let roleFilter = '';
const changing = new Set<string>();

const usd = (n: number) => '$' + n.toLocaleString('en-US');
const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return shortDate(iso);
};

export async function officeScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role !== 'owner') return h('p', { class: 'empty' }, 'Office is Zuhayr\'s page.');
  let snap: SnapRow | null;
  let done: Set<string>;
  let ans: Answer[];
  try {
    const [s, t, a] = await Promise.all([snapshot(), ticks(), answers()]);
    snap = s; ans = a;
    done = new Set(t.filter((x) => x.done).map((x) => x.task_key));
  } catch {
    return h('div', { class: 'section' }, h('p', { class: 'empty' }, 'Office didn\'t load.'),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
  }
  if (!snap) {
    return h('div', { class: 'section' }, h('p', { class: 'empty' },
      'The brain hasn\'t synced yet. It copies over every hour from 8 AM to 11 PM.'));
  }
  const s = snap.data;
  const answered = new Map(ans.map((a) => [a.decision_key, a]));
  const waiting = s.decisions.filter((d) => !answered.has(d.key)).length;
  const mine = s.tasks.zuhayr.filter((t) => !done.has(t.key)).length;
  // synced_at moves only when something changed (the sync skips unchanged hours), so warn late.
  const stale = Date.now() - new Date(snap.synced_at).getTime() > 4 * 3600000;

  const jump = (id: string, label: string, n?: number) => h('button', {
    type: 'button', class: 'chip', onclick: (() => ctx.go('office', id)) as EventListener,
  }, label, n ? h('span', { class: 'n' }, ' ' + n) : null);

  return h('div', { class: 'office' },
    h('div', { class: 'office-top' },
      h('span', { class: stale ? 'chip warn' : 'meta muted' }, `Brain updated ${ago(snap.synced_at)}`),
      TEST_APP ? h('p', { class: 'meta muted' }, 'Test app: ticks and answers here stay here. Only the live app sends them to the brain.') : null,
      h('div', { class: 'office-jump' }, jump('today', 'Today', mine), jump('decisions', 'Decisions', waiting),
        jump('handoffs', 'Handoffs', s.handoffs.length), jump('chats', 'Chats'))),
    todaySection(s.tasks.zuhayr, s.tasks.claude, done, ctx),
    decisionsSection(s.decisions, answered, ctx),
    handoffsSection(s.handoffs, s.today, ctx),
    chatsSection(s.chats, snap));
}

// ------------------------------------------------------------------ Today

function todaySection(yours: OTask[], claude: OTask[], done: Set<string>, ctx: Ctx): HTMLElement {
  const open = yours.filter((t) => !done.has(t.key));
  const closed = yours.filter((t) => done.has(t.key));
  const tick = (t: OTask, on: boolean) => {
    const box = h('input', { type: 'checkbox', 'aria-label': (on ? 'Untick ' : 'Done: ') + t.title }) as HTMLInputElement;
    box.checked = on;
    box.onchange = async () => {
      box.disabled = true;
      const err = await setTick(t.key, t.title, box.checked);
      ctx.refresh(err ?? (box.checked ? (TEST_APP ? 'Done (test app: not sent to the brain).' : 'Done. The brain gets it on the next sync.') : 'Back on your list.'));
    };
    return h('label', { class: 'otask' + (on ? ' done' : '') }, box,
      h('span', { class: 'grow' }, h('b', {}, t.title), taskMeta(t)));
  };
  return h('section', { class: 'section', id: 'sec-today' }, h('h3', {}, 'Your tasks'),
    open.length ? h('div', { class: 'list' }, ...open.map((t) => tick(t, false))) : h('p', { class: 'empty' }, 'Nothing on your list.'),
    closed.length ? h('details', { class: 'fold mt8' }, h('summary', {}, `Done (${closed.length})`),
      h('div', { class: 'list mt8' }, ...closed.map((t) => tick(t, true)))) : null,
    h('h3', { class: 'mt10' }, 'Claude\'s tasks'),
    claude.length ? h('div', { class: 'list' }, ...claude.map((t) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, t.title), taskMeta(t)))))
      : h('p', { class: 'empty' }, 'Nothing due for the chats today.'));
}

function taskMeta(t: OTask): HTMLElement {
  return h('span', { class: 'ometa' },
    t.due ? dueChip(t.due) : null,
    h('span', { class: 'meta' }, [t.source === 'Handoff' ? null : t.source, t.detail].filter(Boolean).join(' · ')),
    t.link ? h('a', { href: t.link, target: '_blank', rel: 'noopener' }, 'Open') : null);
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
function dueChip(due: string): HTMLElement {
  const t = today();
  const cls = due < t ? 'chip late' : due === t ? 'chip soon' : 'chip';
  return h('span', { class: cls }, due < t ? `Late · ${shortDate(due)}` : due === t ? 'Due today' : `Due ${shortDate(due)}`);
}

// ------------------------------------------------------------------ Decisions

function decisionsSection(list: ODecision[], answered: Map<string, Answer>, ctx: Ctx): HTMLElement {
  const wait = list.filter((d) => !answered.has(d.key));
  const did = list.filter((d) => answered.has(d.key));
  return h('section', { class: 'section', id: 'sec-decisions' }, h('h3', {}, 'Decisions'),
    list.length ? null : h('p', { class: 'empty' }, 'No decisions waiting.'),
    wait.length ? h('div', { class: 'list' }, ...wait.map((d) => decisionCard(d, null, ctx))) : list.length ? h('p', { class: 'empty' }, 'All answered.') : null,
    did.length ? h('details', { class: 'fold mt8' }, h('summary', {}, `Answered (${did.length})`),
      h('div', { class: 'list mt8' }, ...did.map((d) => decisionCard(d, answered.get(d.key)!, ctx)))) : null);
}

function decisionCard(d: ODecision, a: Answer | null, ctx: Ctx): HTMLElement {
  const save = async (answer: string, btn?: HTMLButtonElement) => {
    if (btn) btn.disabled = true;
    const err = await saveAnswer(d.key, d.text, answer);
    if (!err) changing.delete(d.key);
    ctx.refresh(err ?? (TEST_APP ? `Answered: ${answer} (test app: not sent to the brain).` : `Answered: ${answer}. Chief of Staff gets it on the next sync.`));
  };
  const box = h('textarea', { 'aria-label': 'Your answer', placeholder: d.answer_in_chat ? 'Your answer' : 'Something else', maxlength: '2000' }) as HTMLTextAreaElement;
  const send = h('button', { type: 'button', class: 'btn small', onclick: ((ev: Event) => void save(box.value, ev.currentTarget as HTMLButtonElement)) as EventListener }, 'Save answer');
  const showOptions = !a || changing.has(d.key);

  return h('div', { class: 'odec' + (a ? ' answered' : '') },
    h('div', { class: 'odec-head' }, h('b', {}, d.text), d.dollars ? h('span', { class: 'chip' }, usd(d.dollars)) : null),
    a ? h('div', { class: 'meta' }, `Your answer: ${a.answer} · ${dateTime(a.answered_at)}`) : null,
    a && !showOptions ? h('button', { type: 'button', class: 'btn small', onclick: (() => { changing.add(d.key); ctx.refresh(); }) as EventListener }, 'Change') : null,
    showOptions && d.options.length ? h('div', { class: 'oopts' }, ...d.options.map((o) => h('button', {
      type: 'button', class: 'btn' + (a?.answer === o.label ? ' primary' : ''), title: o.hint ?? undefined,
      onclick: ((ev: Event) => void save(o.label, ev.currentTarget as HTMLButtonElement)) as EventListener,
    }, o.label, o.hint ? h('span', { class: 'hint' }, o.hint) : null))) : null,
    showOptions ? (d.options.length
      ? h('details', { class: 'fold' }, h('summary', {}, 'Other answer'), h('div', { class: 'stack mt8' }, box, send))
      : h('div', { class: 'stack' }, box, send)) : null);
}

// ------------------------------------------------------------------ Handoffs

function handoffsSection(list: OHandoff[], snapDay: string, ctx: Ctx): HTMLElement {
  const roles = [...new Set(list.map((x) => x.to).filter(Boolean))].sort();
  if (roleFilter && !roles.includes(roleFilter)) roleFilter = '';
  const pick = h('select', { 'aria-label': 'Filter by role' },
    h('option', { value: '' }, `All roles (${list.length})`),
    ...roles.map((r) => h('option', { value: r }, `${r} (${list.filter((x) => x.to === r).length})`))) as HTMLSelectElement;
  pick.value = roleFilter;
  pick.onchange = () => { roleFilter = pick.value; ctx.refresh(); };
  const shown = roleFilter ? list.filter((x) => x.to === roleFilter) : list;
  const late = list.filter((x) => x.due && x.due < snapDay).length;
  return h('details', { class: 'fold section', id: 'sec-handoffs', open: roleFilter ? true : undefined },
    h('summary', {}, `Open handoffs (${list.length}${late ? `, ${late} late` : ''})`),
    h('div', { class: 'mt8' }, pick,
      shown.length ? h('div', { class: 'list mt8' }, ...shown.map((x) => h('div', { class: 'row ohand' },
        h('div', { class: 'grow' }, h('b', {}, x.title),
          h('div', { class: 'meta' }, `${x.from || '?'} → ${x.to || '?'}${x.status !== 'open' ? ' · ' + x.status : ''}`)),
        x.due ? dueChip(x.due) : h('span', { class: 'meta' }, 'No due date'))))
        : h('p', { class: 'empty' }, 'No open handoffs.')));
}

// ------------------------------------------------------------------ Chats

function chatsSection(chats: OChat[], snap: SnapRow): HTMLElement {
  const live = [...chats].sort((a, b) => (b.last_at ?? '').localeCompare(a.last_at ?? ''));
  return h('details', { class: 'fold section', id: 'sec-chats' }, h('summary', {}, `Chats (${chats.length})`),
    h('div', { class: 'mt8' },
      h('p', { class: 'meta muted' }, `Brain updated ${dateTime(snap.synced_at)}${snap.brain_sha ? ' · ' + snap.brain_sha.slice(0, 7) : ''}` +
        (snap.data.dash_as_of ? ` · dashboard inputs from ${dateTime(snap.data.dash_as_of)}` : '')),
      live.length ? h('div', { class: 'list' }, ...live.map((c) => h('div', { class: 'row ochat' },
        h('div', { class: 'grow' },
          h('b', {}, c.chat ?? c.role, c.chat && c.chat !== c.role ? h('span', { class: 'meta' }, ' · ' + c.role) : null),
          h('div', { class: 'meta' }, c.last_line ?? (c.note ? `Not running (${c.note})` : 'No log yet')),
          c.status ? h('div', { class: 'meta' }, c.status) : null),
        h('span', { class: 'meta when' }, c.last_at ? ago(c.last_at) : '')))) : h('p', { class: 'empty' }, 'No chats in Roles.md.')));
}
