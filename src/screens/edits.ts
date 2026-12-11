// Edits: the edit board (0028). Steps Not started → In progress → In review → Delivered.
// Phone: step tabs with counts, one step at a time. Laptop (>=900px): four columns.
// A List view shows the same cards in due-date order.
//
// Editors move their own edit forward: Start, then Send for review with a Frame.io / Drive /
// MEGA link. Zuhayr (and Huzaifa, for crew edits) review: Approve (asks for the delivery link,
// closes the ticket) or Request changes (a note; revisions + 1, back to In progress, the editor
// is told). The database functions check all of this; the buttons only show who can use them.
// Crew see job titles by the public rule and no private client names (edit_board()).
// Each send for review is a version (v1, v2, ...), worked out from the review history
// (lib/versions.ts); the approved one is marked. Approve and Request changes ask once.
import '../styles/edits.css';
import '../styles/mega.css';
import { emptyState } from './ui';
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { versionsOf, type Versions } from '../lib/versions';
import {
  approveEdit, editBoard, requestChanges, reviewsFor, sendForReview, startEdit, STEPS,
  type BoardEdit, type ReviewRow, type Step,
} from '../lib/editboard';
import type { Ctx } from '../modules/types';
import { dateTime, shortDate } from './fmt';
import { needsYou, plural } from './needs';
import { editStatus } from '../lib/status';
import { editFolders } from '../lib/mega';

// View and phone step survive redraws (live updates) for this session.
let view: 'board' | 'list' = (localStorage.getItem('crewhub-edits-view') as 'board' | 'list') || 'board';
let step: Step | null = null;

/** Today on this phone, YYYY-MM-DD (due dates are plain dates). */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Jobs > My edits opens one edit's card here (0032): its step tab, scrolled to the card.
let focus: string | null = null;
export function openEditCard(ctx: Ctx, id: string): void {
  focus = id;
  ctx.go('edits', 'edit-' + id);
}

export async function editsScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me } = ctx;
  const lead = me.role === 'owner' || me.role === 'partner';
  const rows = await editBoard();
  if (!rows) {
    return h('div', { class: 'section' }, h('p', { class: 'empty' }, "Edits didn't load."),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
  }
  // MEGA folders of the edits' shoots (0035): folder for "Use shoot folder", final link for Approve.
  const open = rows.filter((e) => e.status !== 'Delivered').map((e) => e.id);
  const [history, folders] = await Promise.all([reviewsFor(rows.map((e) => e.id)), editFolders(open)]);
  const folderOf = (id: string) => folders.find((f) => f.edit_id === id);
  const t0 = localToday();
  const act = async (fn: () => Promise<string | null>, ok: string) => ctx.refresh((await fn()) ?? ok);
  const byStep = (s: Step) => rows.filter((e) => e.status === s);
  const waiting = byStep('In review').filter((e) => e.person_id !== me.id || me.role === 'owner');
  const f = focus ? rows.find((e) => e.id === focus) : undefined;
  focus = null;
  if (f) { step = f.status as Step; view = 'board'; }
  if (!step) step = lead && waiting.length ? 'In review' : rows.some((e) => e.status === 'In progress') ? 'In progress' : 'Not started';

  // ---------------------------------------------------------------- one card
  const card = (e: BoardEdit, showStep: boolean) => {
    const mine = e.person_id === me.id;
    const late = !!e.due && e.due < t0 && e.status !== 'Delivered';
    const canReview = lead && e.status === 'In review';
    const meta = [e.client, lead && !mine ? e.editor : null].filter(Boolean).join(' · ');
    const past = history.filter((r) => r.edit_id === e.id);
    const v = versionsOf(past);
    return h('article', { class: 'job eb-card' + (late ? ' late' : ''), id: 'sec-edit-' + e.id, 'aria-label': e.title },
      h('div', { class: 'row-line' }, h('b', { class: 'eb-title' }, e.title),
        showStep ? h('span', { class: 'chip' + (e.status === 'In review' ? ' on' : '') }, editStatus(e.status)) : null),
      meta ? h('div', { class: 'meta muted' }, meta) : null,
      h('div', { class: 'eb-tags' },
        versionChip(e, v),
        e.due ? h('span', { class: late ? 'chip late' : 'chip' }, (late ? 'Late · due ' : 'Due ') + shortDate(e.due)) : h('span', { class: 'chip' }, 'No due date'),
        e.revisions ? h('span', { class: 'chip' }, `${e.revisions} ${plural(e.revisions, 'revision')}`) : null,
        e.changes_requested ? h('span', { class: 'chip eb-flag' }, 'Changes requested') : null,
        e.est_hours ? h('span', { class: 'chip' }, `About ${Number(e.est_hours)}h`) : null),
      e.changes_requested && e.last_note ? h('p', { class: 'eb-note' }, e.last_note) : null,
      e.note ? h('p', { class: 'meta muted' }, e.note) : null,
      links(e),
      mine && e.status === 'Not started'
        ? h('div', { class: 'actions mt8' }, h('button', { type: 'button', class: 'btn small primary', onclick: (() => act(() => startEdit(e.id), `${e.title}: started`)) as EventListener }, 'Start'))
        : null,
      mine && (e.status === 'Not started' || e.status === 'In progress') ? sendForm(e) : null,
      canReview ? reviewForms(e, v) : null,
      past.length ? historyFold(past, v) : null);
  };

  const links = (e: BoardEdit) => {
    const a = [
      e.review_link && e.status !== 'Delivered' ? h('a', { href: e.review_link, target: '_blank', rel: 'noopener noreferrer', class: 'btn small' }, 'Open review link') : null,
      e.delivery_link && e.status === 'Delivered' ? h('a', { href: e.delivery_link, target: '_blank', rel: 'noopener noreferrer', class: 'btn small' }, 'Open delivery') : null,
    ].filter(Boolean) as HTMLElement[];
    return a.length ? h('div', { class: 'actions mt8' }, ...a) : null;
  };

  const sendForm = (e: BoardEdit) => {
    const link = h('input', { type: 'url', inputmode: 'url', placeholder: 'https://… Frame.io, Drive or MEGA', 'aria-label': 'Review link for ' + e.title, value: e.review_link ?? '' }) as HTMLInputElement;
    const folder = folderOf(e.id)?.folder_url;
    const use = folder ? h('button', { type: 'button', class: 'btn small eb-usefolder', onclick: (() => { link.value = folder; link.focus(); }) as EventListener }, 'Use shoot folder') : null;
    return h('details', { class: 'eb-act' }, h('summary', { class: 'btn small' }, 'Send for review'),
      h('div', { class: 'stack mt8' }, link, use,
        h('button', { type: 'button', class: 'btn primary', onclick: (() => act(() => sendForReview(e.id, link.value), `${e.title}: sent for review`)) as EventListener }, 'Send')));
  };

  // "v2" while it moves; "v2 approved" once delivered. Nothing before the first send.
  const versionChip = (e: BoardEdit, v: Versions) => {
    if (!v.current) return null;
    if (e.status === 'Delivered' && v.approved) return h('span', { class: 'chip on eb-ver' }, `v${v.approved} approved`);
    return h('span', { class: 'chip eb-ver' + (e.status === 'In review' ? ' on' : '') }, `v${v.current}` + (e.status === 'In review' ? ' in review' : ''));
  };

  const reviewForms = (e: BoardEdit, v: Versions) => {
    const ver = v.current ? `v${v.current} of ` : '';
    const link = h('input', { type: 'url', inputmode: 'url', placeholder: 'Delivery link (MEGA, Drive or Frame.io)', 'aria-label': 'Delivery link for ' + e.title, value: e.delivery_link ?? folderOf(e.id)?.final_url ?? '' }) as HTMLInputElement;
    const note = h('textarea', { rows: '3', placeholder: 'What needs to change', 'aria-label': 'Changes for ' + e.title }) as HTMLTextAreaElement;
    return h('div', { class: 'eb-review' },
      h('details', { class: 'eb-act' }, h('summary', { class: 'btn small primary' }, 'Approve'),
        h('div', { class: 'stack mt8' }, link,
          !e.delivery_link && folderOf(e.id)?.final_url ? h('p', { class: 'meta muted' }, "Filled in with the shoot's client link (04 Final).") : null,
          h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
            if (!(await ask(`Approve ${ver}${e.title}?`, 'Approve and deliver', 'It is marked Delivered and the editor is told.'))) return;
            await act(() => approveEdit(e.id, link.value), `${e.title}: v${v.current || 1} approved`);
          }) as EventListener }, 'Approve and deliver'))),
      h('details', { class: 'eb-act' }, h('summary', { class: 'btn small' }, 'Request changes'),
        h('div', { class: 'stack mt8' }, note,
          h('button', { type: 'button', class: 'btn', onclick: (async () => {
            if (!note.value.trim()) { await act(() => requestChanges(e.id, note.value), ''); return; } // shows "Say what needs to change."
            if (!(await ask(`Send changes on ${ver}${e.title} to ${e.editor ?? 'the editor'}?`, 'Send changes'))) return;
            await act(() => requestChanges(e.id, note.value), `Changes sent to ${e.editor ?? 'the editor'}`);
          }) as EventListener }, 'Send changes'))));
  };

  const historyFold = (past: ReviewRow[], v: Versions) => h('details', { class: 'fold eb-hist' }, h('summary', {}, `History (${past.length})`),
    h('ul', {}, ...past.map((r) => h('li', { class: r.decision === 'approved' ? 'approved' : undefined },
      h('span', { class: 'when' }, dateTime(r.at)), ' ',
      h('b', { class: 'eb-v' }, `v${v.of.get(r.id) ?? 1}`), ' ',
      { sent: 'sent for review', approved: 'approved', changes: 'changes requested' }[r.decision],
      r.people?.name ? ` by ${r.people.name.split(' ')[0]}` : '',
      r.note ? h('div', { class: 'meta muted' }, r.note) : null))));

  // ---------------------------------------------------------------- views
  const empty = (s: Step) => h('p', { class: 'empty' }, {
    'Not started': 'Nothing waiting to start.', 'In progress': 'Nothing in progress.',
    'In review': 'Nothing waiting for review.', Delivered: 'Nothing delivered in the last 30 days.',
  }[s]);

  const board = () => {
    const tabs = h('div', { class: 'tabs eb-steps', role: 'tablist', 'aria-label': 'Steps' });
    const cols = h('div', { class: 'eb-board' });
    for (const s of STEPS) {
      const list = byStep(s);
      const col = h('section', { class: 'eb-col' + (s === step ? ' on' : ''), 'aria-label': editStatus(s) },
        h('h3', { id: s === 'In review' ? 'sec-review' : undefined }, editStatus(s), h('em', {}, String(list.length))),
        list.length ? h('div', { class: 'list' }, ...list.map((e) => card(e, false))) : empty(s));
      const tab = h('button', { type: 'button', role: 'tab', 'aria-selected': s === step ? 'true' : 'false' }, editStatus(s), h('span', { class: 'n' }, String(list.length)));
      tab.addEventListener('click', () => {
        step = s;
        tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', b === tab ? 'true' : 'false'));
        cols.querySelectorAll('.eb-col').forEach((c) => c.classList.toggle('on', c === col));
      });
      tabs.append(tab); cols.append(col);
    }
    // Keep the picked step tab in view on narrow phones (the tab row scrolls sideways).
    // Only the tab row scrolls, never the page (this also runs on live redraws).
    requestAnimationFrame(() => {
      const sel = tabs.querySelector<HTMLElement>('[aria-selected="true"]');
      if (sel) tabs.scrollLeft = sel.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - sel.clientWidth) / 2;
    });
    return h('div', {}, tabs, cols);
  };

  const list = () => {
    const open = rows.filter((e) => e.status !== 'Delivered').sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
    const done = byStep('Delivered');
    return h('div', {},
      open.length ? h('div', { class: 'list' }, ...open.map((e) => card(e, true))) : (lead ? h('p', { class: 'empty' }, 'No edits in progress.') : emptyState('No edits on you.', ['Find an edit to grab', () => ctx.go('jobs')])),
      done.length ? h('details', { class: 'fold mt10' }, h('summary', {}, `Delivered, last 30 days (${done.length})`),
        h('div', { class: 'list mt8' }, ...done.map((e) => card(e, true)))) : null);
  };

  const toggle = h('div', { class: 'tabs eb-view', role: 'tablist', 'aria-label': 'View' },
    ...(['board', 'list'] as const).map((v) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': v === view ? 'true' : 'false',
      onclick: (() => { view = v; localStorage.setItem('crewhub-edits-view', v); ctx.refresh(); }) as EventListener,
    }, v === 'board' ? 'Board' : 'List')));

  const late = rows.filter((e) => e.due && e.due < t0 && e.status !== 'Delivered');
  return h('div', { class: 'eb' },
    lead ? needsYou([
      { n: waiting.length, text: `${plural(waiting.length, 'edit')} waiting for review`, go: () => { step = 'In review'; view = 'board'; ctx.go('edits', 'review'); } },
      { n: late.length, text: `${plural(late.length, 'edit')} past due`, go: () => { view = 'list'; ctx.refresh(); } },
    ]) : null,
    h('div', { class: 'row-line eb-head' }, h('h2', {}, lead ? 'Edit board' : 'Your edits'), toggle),
    rows.length || lead ? (view === 'board' ? board() : list()) : emptyState('No edits on you.', ['Find an edit to grab', () => ctx.go('jobs')]));
}
