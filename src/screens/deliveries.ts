// Deliveries (F22): where every edit stands on its way to Zuhayr, grouped
//   Waiting on you   In review: the editor tapped Delivered (or sent a link). One tap opens
//                    what they delivered; Approve (5 s Undo) or Needs changes with a note.
//   Late             not delivered and past due (Central time)
//   In edit          to do / in progress, changes requested first
//   Delivered this week
// Owner sees everyone's; partner crew edits (and can review them, edit_review() decides);
// crew their own, with "Waiting on Zuhayr" and a way back to To edit. Approve only closes the
// edit and the ticket: nothing client-facing is sent or queued. No money on this screen, except
// the owner-only Delivery messages (0088), whose plan line can carry a monthly price.
import '../styles/edits.css';
import '../styles/delivery.css';
import { h } from '../lib/dom';
import { approveEdit, editBoard, requestChanges, reviewsFor, type BoardEdit } from '../lib/editboard';
import { versionsOf } from '../lib/versions';
import { deliveryLink, lastRunAt, megaLastRun, OFFLINE, runLine, ticketLinks, type TicketFolder } from '../lib/mega';
import { groupDeliveries, isLate, nextVersion, FOLDER_RULES } from '../lib/delivery';
import { editStatus } from '../lib/status';
import { ago, todayCentral } from '../lib/when';
import { toast, undoable } from '../lib/undo';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { emptyState } from './ui';
import { folderMaking, openLink } from './upload';
import { withMegaNote } from './megastep';
import { jobsAt } from './jobs';
import { deliveryMessages } from './deliverymsgs';
import { clientReports } from './clientreports';

export async function deliveriesScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me } = ctx;
  const owner = me.role === 'owner';
  const crew = me.role === 'crew';
  const rows = await editBoard();
  if (!rows) {
    return h('div', { class: 'dv' }, h('h2', {}, 'Deliveries'), h('p', { class: 'empty' }, "Deliveries didn't load."),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
  }
  const today = todayCentral();
  const g = groupDeliveries(rows, me.id, owner || crew, today);
  const shown = [...g.waiting, ...g.late, ...g.inEdit, ...g.delivered];
  const [history, folders] = await Promise.all([
    reviewsFor(shown.map((e) => e.id)),
    ticketLinks(shown.flatMap((e) => (e.ticket_id ? [e.ticket_id] : []))),
  ]);

  // ---------------------------------------------------------------- one edit
  const card = (e: BoardEdit) => {
    const sent = versionsOf(history.filter((r) => r.edit_id === e.id)).current;
    const late = isLate(e.due, e.status, today);
    const f: TicketFolder | undefined = e.ticket_id ? folders?.get(e.ticket_id) : undefined;
    const waiting = e.status === 'In review';
    const canReview = waiting && !crew && (owner || e.person_id !== me.id);
    const msg = h('p', { class: 'msg' });
    const chip = e.changes_requested ? h('span', { class: 'chip wn' }, 'Needs changes')
      : h('span', { class: 'chip' + (waiting ? ' on' : e.status === 'Delivered' ? ' ok' : '') }, editStatus(e.status));
    const ver = e.status === 'Delivered' || waiting ? (sent ? `v${sent}` : null) : sent ? `v${nextVersion(sent, e.changes_requested)} next` : null;
    const art = h('article', { class: 'job dv-card' + (late ? ' dv-late' : ''), id: 'sec-dv-' + e.id, 'aria-label': e.title },
      h('div', { class: 'row-line' }, h('b', {}, e.title), chip),
      h('div', { class: 'meta muted' }, [e.client, crew ? null : e.editor].filter(Boolean).join(' · ')),
      h('div', { class: 'eb-tags' },
        ver ? h('span', { class: 'chip eb-ver' }, ver) : null,
        e.status === 'Delivered' ? h('span', { class: 'chip' }, 'Delivered ' + ago(e.updated_at))
          : e.due ? h('span', { class: late ? 'chip late' : 'chip' }, (late ? 'Late · due ' : 'Due ') + shortDate(e.due)) : h('span', { class: 'chip' }, 'No due date')),
      e.changes_requested && e.last_note ? h('p', { class: 'eb-note dv-note' }, e.last_note) : null,
      folderRow(e, f),
      canReview ? review(e, sent) : null,
      crew && (e.status === 'Not started' || e.status === 'In progress')
        ? h('div', { class: 'actions mt8' }, h('button', { type: 'button', class: 'btn small', onclick: (() => { jobsAt('edit'); ctx.go('jobs', 'edit'); }) as EventListener }, 'Open in To edit'))
        : null,
      msg);
    return art;
  };

  // One tap: what was delivered (In review: the delivered link; Delivered: the delivery link),
  // else the ticket's own Delivery folder. Folder not made: the plain making line.
  const folderRow = (e: BoardEdit, f: TicketFolder | undefined) => {
    const done = e.status === 'Delivered' ? e.delivery_link : e.status === 'In review' ? e.review_link : null;
    if (done) return h('div', { class: 'up-row' }, openLink(done, e.status === 'Delivered' ? 'Open delivery' : 'Open what was delivered'));
    if (!e.ticket_id) return null;
    if (!folders) return h('p', { class: 'meta muted' }, "Links didn't load. Pull down to try again.");
    const dl = deliveryLink(f);
    return f?.folder_url && dl.url ? h('div', { class: 'up-row' }, withMegaNote(openLink(dl.url, 'Open ' + dl.label))) : folderMaking();
  };

  // Approve (5 s Undo, then edit_review): Delivered, ticket done, the editor told. Needs changes:
  // a note, back on the editor's To edit at the top with the note, next version.
  const review = (e: BoardEdit, sent: number) => {
    const v = `v${sent || 1}`;
    const approve = h('button', { type: 'button', class: 'btn small primary', onclick: ((ev: Event) => {
      if (!navigator.onLine) { toast(OFFLINE); return; }
      const b = ev.currentTarget as HTMLButtonElement;
      const art = b.closest<HTMLElement>('.dv-card')!;
      b.disabled = true;
      undoable(`${e.title}: ${v} approved. Nothing goes to the client.`, {
        apply: () => { art.hidden = true; },
        revert: () => { art.hidden = false; b.disabled = false; },
        commit: () => approveEdit(e.id, ''),
        after: (err) => { if (err) { art.hidden = false; b.disabled = false; toast(err); } else ctx.refresh(); },
      });
    }) as EventListener }, 'Approve');
    const note = h('textarea', { rows: '3', placeholder: 'What needs to change', 'aria-label': 'Changes for ' + e.title }) as HTMLTextAreaElement;
    const err = h('p', { class: 'msg' });
    const send = h('button', { type: 'button', class: 'btn', onclick: ((ev: Event) => {
      if (!note.value.trim()) { err.className = 'msg err'; err.textContent = 'Say what needs to change.'; note.focus(); return; }
      if (!navigator.onLine) { toast(OFFLINE); return; }
      const b = ev.currentTarget as HTMLButtonElement;
      const art = b.closest<HTMLElement>('.dv-card')!;
      b.disabled = true;
      const text = note.value;
      undoable(`Changes sent to ${e.editor ?? 'the editor'}.`, {
        apply: () => { art.hidden = true; },
        revert: () => { art.hidden = false; b.disabled = false; },
        commit: () => requestChanges(e.id, text),
        after: (x) => { if (x) { art.hidden = false; b.disabled = false; err.className = 'msg err'; err.textContent = x; } else ctx.refresh(); },
      });
    }) as EventListener }, 'Send changes');
    return h('div', { class: 'dv-review' },
      h('div', { class: 'actions' }, approve,
        h('details', { class: 'eb-act dv-changes' }, h('summary', { class: 'btn small' }, 'Needs changes'),
          h('div', { class: 'stack mt8' }, note, send, err))));
  };

  const section = (id: string, title: string, list: BoardEdit[], empty: string) =>
    h('section', { class: 'section dv-sec', id: 'sec-' + id },
      h('h3', {}, title, h('em', { class: 'dv-n' }, String(list.length))),
      list.length ? h('div', { class: 'list' }, ...list.map(card)) : h('p', { class: 'empty' }, empty));

  // The MEGA worker: owner gets ok / failed; everyone else just when it last ran.
  const run = h('p', { class: 'meta muted dv-run' });
  if (owner) void megaLastRun().then((r) => { run.textContent = r ? `${runLine(r)}, ${ago(r.started_at)}` : 'MEGA has not run yet.'; if (r && !r.ok) run.className = 'meta mega-err dv-run'; });
  else void lastRunAt().then((t) => { run.textContent = t ? `MEGA last ran ${ago(t)}.` : ''; });

  const nothing = !shown.length;
  return h('div', { class: 'dv' },
    h('h2', {}, 'Deliveries'),
    run,
    owner ? deliveryMessages() : null,
    owner ? clientReports() : null,
    // F35: how to keep MEGA tidy next to the sorter. Open by default for crew, folded for Zuhayr.
    h('details', { class: 'up-how dv-rules', open: crew }, h('summary', {}, 'How to use the MEGA folders'),
      h('ul', { class: 'meta muted' }, ...FOLDER_RULES.map((r) => h('li', {}, r)))),
    nothing
      ? (crew ? emptyState('No edits on you.', ['Find an edit to grab', () => { jobsAt('edit'); ctx.go('jobs'); }]) : emptyState('Nothing in edit or waiting on you.'))
      : h('div', {},
        section('waiting', crew ? 'Waiting on Zuhayr' : 'Waiting on you', g.waiting, crew ? 'Nothing waiting on Zuhayr.' : 'Nothing to review.'),
        section('late', 'Late', g.late, 'Nothing late.'),
        section('inedit', 'In edit', [...g.inEdit].sort((a, b) => Number(b.changes_requested) - Number(a.changes_requested)), 'Nothing in edit.'),
        section('delivered', 'Delivered this week', g.delivered, 'Nothing delivered this week.')));
}
