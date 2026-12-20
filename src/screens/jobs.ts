// Jobs (0032, Slate; split by work in 0036): one tab for work to take and work I hold.
//   To shoot  my shoot tickets, each with its MEGA folder, the Raw / Delivery steps and Done
//             uploading; then shoot jobs open to grab (tickets.ts). The server refuses a grab
//             that overlaps one of my shoots ("Clashes with <shoot>", 0032 trigger).
//   To edit   my edit / design tickets, each with Open Raw, Open Delivery/<its folder>, Delivered, the steps,
//             the review link filled in from that folder and Send for review; then edit jobs
//             open to grab. Uploads always go to that ticket's own folder.
//   Tasks     my tasks (0036). Offers, My gear as before.
// Owner and partner also get "All tickets": the team's tasks (New task), then every current
// ticket split the same way (To shoot / To edit), sortable by client, date, status or person
// (kept on this device), with the folder path and, for _Inbox folders, Move to client.
// Zuhayr assigns directly (assign_ticket(), warns on a clash), Huzaifa offers.
// Owner only: Booking intake and Quotes (their own screens, shown here as segments).
// Only the open segment's data is loaded. Counts come from hub_counts() (one call).
import { h } from '../lib/dom';
import { takeSeg } from '../lib/nav';
import { listTickets, crewList, type Ticket } from '../lib/data';
import { gearDesk } from '../lib/gear';
import { myOffers, partName, respondOffer, longDay } from '../lib/shoots';
import { openShoot } from '../lib/shootlink';
import { hubCounts, type HubCounts } from '../lib/hubs';
import { editStatus, statusTone, ticketStatus } from '../lib/status';
import type { Ctx } from '../modules/types';
import { NO_CLIENT, openTicketsView, partLabel, when, type Job } from './tickets';
import { openEditCard } from './edits';
import { bookingScreen } from './booking';
import { quoteScreen } from './quote';
import { shortDate } from './fmt';
import { emptyState, segScroller } from './ui';
import { undoable } from '../lib/undo';
import { ask } from '../lib/ask';
import { listTasks } from '../lib/tasks';
import { myTasks, teamTasks } from './tasks';
import { clientNames } from '../lib/data';
import { editBoard as loadBoard, reviewsFor, sendForReview, startEdit, type BoardEdit } from '../lib/editboard';
import { deliveryLink, taskFolders, ticketFolders, ticketLinks, type TicketFolder } from '../lib/mega';
import { isLate, nextVersion } from '../lib/delivery';
import { versionsOf } from '../lib/versions';
import { todayCentral } from '../lib/when';
import { savedSort, sortBy, sortMenu, type SortBy } from '../lib/sort';
import { openPicker } from './picker';
import { assignControl } from './assignmenu';
import { ackTicket } from '../lib/crewflow';
import { at } from '../lib/when';
import { ticketBriefs, type TicketBrief } from '../lib/brief';
import { briefSheet, editCardBrief, shootCardBrief } from './brief';
import { deliveredBtn, doneUploadingBtn, folderMaking, megaLinks, moveToClient, pathLine, savedPick, slotPicker, uploadSteps } from './upload';

type Seg = 'shoot' | 'edit' | 'tasks' | 'offers' | 'gear' | 'all' | 'booking' | 'quotes';
let seg: Seg = 'shoot'; // kept while the app is open

/** Open Jobs on a segment (Home's task rows open the team list or my tasks). */
export function jobsAt(s: Seg): void { seg = s; }

export async function jobsScreen(ctx: Ctx): Promise<HTMLElement> {
  const role = ctx.me.role;
  const lead = role !== 'crew';
  const owner = role === 'owner';
  const counts = await hubCounts();
  const segs: [Seg, string, number | undefined][] = [
    ['shoot', 'To shoot', undefined],
    ['edit', 'To edit', counts?.edits],
    ['tasks', 'Tasks', undefined],
    ['offers', 'Offers', counts?.offers],
    ['gear', 'My gear', counts?.gear],
    ...(lead ? [['all', 'All tickets', counts?.taken] as [Seg, string, number | undefined]] : []),
    ...(owner ? [['booking', 'Booking intake', counts?.booking], ['quotes', 'Quotes', counts?.money?.quotes]] as [Seg, string, number | undefined][] : []),
  ];
  const asked = takeSeg('jobs'); // a link or ctx.go('jobs', 'edit') names the segment (0051)
  if (asked && segs.some(([k]) => k === asked)) seg = asked as Seg;
  if (!segs.some(([k]) => k === seg)) seg = 'shoot';

  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Jobs' }, ...segs.map(([k, label, n]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === seg), onclick: (() => { seg = k; ctx.refresh(); }) as EventListener },
      label, n ? h('span', { class: 'n' }, String(n)) : null)));

  let body: HTMLElement;
  try {
    body = await segment(seg, ctx, counts);
  } catch {
    body = h('p', { class: 'empty' }, "This didn't load. Pull down to try again.");
  }
  // The chips scroll sideways on a phone: fade edge + the open one kept in view (ui.ts).
  return h('div', { class: 'jobs' }, h('h2', {}, 'Jobs'), segScroller(tabs), h('div', { class: 'mt10', id: 'sec-' + seg }, body));
}

async function segment(s: Seg, ctx: Ctx, counts: HubCounts | null): Promise<HTMLElement> {
  const me = ctx.me;
  const toShoot = (id: string) => openShoot(ctx, id, 'jobs');
  switch (s) {
    case 'shoot':
    case 'edit': {
      const tickets = await listTickets();
      return s === 'shoot' ? toShootSeg(ctx, tickets) : toEditSeg(ctx, tickets);
    }

    case 'tasks': {
      const [tasks, folders] = await Promise.all([listTasks(), taskFolders()]);
      if (!tasks) return h('p', { class: 'empty' }, "Tasks didn't load. Pull down to try again.");
      return myTasks(ctx, tasks, folders) ?? emptyState('No tasks on you.', ['See shoots to grab', () => { seg = 'shoot'; ctx.refresh(); }]);
    }

    case 'offers': {
      const list = await myOffers();
      if (!list.length) return emptyState('No offers right now.', ['See open jobs', () => { seg = 'shoot'; ctx.refresh(); }]);
      return h('div', { class: 'list' }, ...list.map((o) => {
        const msg = h('p', { class: 'msg' });
        // Accept: the card goes at once, with Undo; sent when the Undo window closes (undo.ts).
        // An error (e.g. "Clashes with ...") puts the card back and shows under it.
        const accept = (e: Event) => {
          const btn = e.currentTarget as HTMLButtonElement;
          btn.disabled = true;
          const card = btn.closest<HTMLElement>('.job')!;
          undoable(`It's yours: ${o.title}`, {
            apply: () => { card.hidden = true; },
            revert: () => { card.hidden = false; btn.disabled = false; },
            commit: async () => { const [err, r] = await respondOffer(o.offer_id, true); return err ?? (r === 'accepted' ? null : 'This offer has run out.'); },
            after: (err) => { if (err) { msg.className = 'msg err'; msg.textContent = err; } else ctx.refresh(); },
          });
        };
        // Decline can't be undone: ask once.
        const decline = async (e: Event) => {
          const btn = e.currentTarget as HTMLButtonElement;
          if (!(await ask('Decline this shoot?', 'Decline', 'It goes back to Zuhayr to offer to someone else.'))) return;
          btn.disabled = true;
          const [err] = await respondOffer(o.offer_id, false);
          if (err) { msg.className = 'msg err'; msg.textContent = err; btn.disabled = false; return; }
          ctx.refresh('Declined.');
        };
        return h('div', { class: 'job' },
          o.shoot_id ? h('button', { type: 'button', class: 'title-btn', onclick: (() => toShoot(o.shoot_id!)) as EventListener }, o.title) : h('b', {}, o.title),
          h('div', { class: 'meta muted' }, [partName(o.part, o.kind), o.day ? longDay(o.day) : null, o.start_time, o.place].filter(Boolean).join(' · ')),
          h('div', { class: 'meta' }, `From ${o.offered_by ?? 'Zuhayr'}`),
          h('div', { class: 'actions' },
            h('button', { type: 'button', class: 'btn small', onclick: accept as EventListener }, 'Accept'),
            h('button', { type: 'button', class: 'btn small', onclick: decline as EventListener }, 'Decline')),
          msg);
      }));
    }

    case 'gear': {
      const items = await gearDesk();
      if (!items) return h('p', { class: 'empty' }, "Gear didn't load. Pull down to try again.");
      const mine = items.filter((g) => g.holder_id === me.id);
      if (!mine.length) return emptyState('No gear out with you.', ['Check out gear', () => ctx.go('gear')]);
      return h('div', { class: 'list' }, ...mine.map((g) => h('button', { type: 'button', class: 'row tap', onclick: (() => ctx.go('gear')) as EventListener },
        h('span', { class: 'grow' }, h('b', {}, g.name), h('span', { class: 'meta block' }, g.shoot_title ?? 'Not for a shoot')),
        h('span', { class: g.overdue ? 'chip late' : 'chip' }, g.due_back ? (g.overdue ? 'Late · ' : 'Back ') + shortDate(g.due_back) : 'Out'))));
    }

    case 'all':
      return allTickets(ctx, counts);

    case 'booking':
      return bookingScreen(ctx);

    case 'quotes':
      return quoteScreen(ctx);
  }
}

// ---------------------------------------------------------------- To shoot / To edit (mine)

const held = (t: Ticket) => ['grabbed', 'in_progress'].includes(t.status) && t.is_current !== false;
const isShootJob = (t: Ticket) => t.part === 'shoot';

/** My shoot tickets (Raw and Delivery links, steps, Done uploading), then shoot jobs open to grab. */
async function toShootSeg(ctx: Ctx, tickets: Ticket[]): Promise<HTMLElement> {
  const lead = ctx.me.role !== 'crew';
  const mine = tickets.filter((t) => t.person_id === ctx.me.id && isShootJob(t) && held(t))
    .sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999'));
  const [folders, briefs] = await Promise.all([ticketLinks(mine.map((t) => t.id)), ticketBriefs(mine.map((t) => t.id))]);
  const cards = mine.map((t) => {
    const f = folders?.get(t.id);
    return h('div', { class: 'job', id: 'job-' + t.id },
      h('div', { class: 'row-line' },
        t.shoot_id ? h('button', { type: 'button', class: 'title-btn', onclick: (() => openShoot(ctx, t.shoot_id!, 'jobs')) as EventListener }, t.title) : h('b', {}, t.title),
        h('span', { class: 'chip ' + statusTone(t.status) }, ticketStatus(t.status))),
      h('div', { class: 'meta muted' }, [when(t), t.place].filter(Boolean).join(' · ')),
      gotIt(ctx, t),
      shootCardBrief(ctx, briefs.get(t.id), t.shoot_id),
      // Footage → Raw, then Done uploading. Shooters only get Raw (Delivery is the editor's, F22).
      // folders = null: the links didn't load (offline); never claim the folder is being made.
      !folders ? h('p', { class: 'meta muted' }, "Links didn't load. Pull down to try again.")
        : f?.folder_url ? uploadSteps('raw') : folderMaking(),
      f?.folder_url ? h('div', { class: 'up-row' }, megaLinks(f.raw_url ?? f.folder_url, null), doneUploadingBtn(ctx, f.uploaded_at ?? t.uploaded_at, t.id)) : null);
  });
  const open = tickets.filter((t) => isOpenGroup(tickets, t, true));
  let grab = openTicketsView(open, (m) => ctx.refresh(m), (id) => openShoot(ctx, id, 'jobs'), lead, mine, assignFor(ctx));
  const none = !!grab.querySelector('.empty');
  if (none) grab = emptyState('No shoots to grab right now. Keep next week\'s availability set so you get offers.', ['Set availability', () => ctx.go('avail')]);
  return h('div', {},
    h('h3', { class: 'jobs-h' }, 'Your shoots'),
    cards.length ? h('div', { class: 'list' }, ...cards) : h('p', { class: 'empty' }, none ? 'No shoots on you yet.' : 'No shoots on you yet. Grab one below.'),
    h('h3', { class: 'jobs-h' }, 'Open to grab'), grab);
}

/** Zuhayr's Assign ▾ under each open card (0052); nothing for anyone else. */
const assignFor = (ctx: Ctx) => (ctx.me.role === 'owner' ? (j: Job) => assignControl(ctx, { ticket: j.lead.id, title: j.title }) : undefined);

/** True for an open ticket whose job (group) is a shoot job (wantShoot) or an edit-only job. */
function isOpenGroup(all: Ticket[], t: Ticket, wantShoot: boolean): boolean {
  if (t.status !== 'open') return false;
  const hasShoot = all.some((x) => x.group_id === t.group_id && x.part === 'shoot' && x.status !== 'cancelled');
  return wantShoot ? hasShoot : !hasShoot;
}

/** My edit tickets: Raw and Delivery links, steps, Delivered (fills the review link). */
async function toEditSeg(ctx: Ctx, tickets: Ticket[]): Promise<HTMLElement> {
  const lead = ctx.me.role !== 'crew';
  const mine = tickets.filter((t) => t.person_id === ctx.me.id && !isShootJob(t) && held(t));
  const [folders, board, briefs] = await Promise.all([ticketLinks(mine.map((t) => t.id)), loadBoard(), ticketBriefs(mine.map((t) => t.id))]);
  const editOf = (t: Ticket) => (board ?? []).find((e) => e.ticket_id === t.id && e.person_id === ctx.me.id);
  // Changes requested first (Zuhayr is waiting), then by due date.
  const rows = mine.map((t) => ({ t, e: editOf(t) }))
    .filter(({ e }) => !e || e.status !== 'Delivered')
    .sort((a, b) => Number(!!b.e?.changes_requested) - Number(!!a.e?.changes_requested)
      || (a.e?.due ?? a.t.due ?? '9999').localeCompare(b.e?.due ?? b.t.due ?? '9999'));
  // Versions come from the review history (lib/versions.ts): v1, v2 ...
  const history = await reviewsFor(rows.flatMap(({ e }) => (e ? [e.id] : [])));
  const today = todayCentral();
  const cards = rows.map(({ t, e }) => editCard(ctx, t, e, folders, versionsOf(history.filter((r) => r.edit_id === e?.id)).current, today, briefs.get(t.id)));
  // Edit-only jobs open to grab; a shoot's edit part is grabbed from To shoot ("Grab shoot + edit").
  const open = tickets.filter((t) => isOpenGroup(tickets, t, false));
  let grab = openTicketsView(open, (m) => ctx.refresh(m), undefined, lead, [], assignFor(ctx));
  if (grab.querySelector('.empty')) grab = h('p', { class: 'empty' }, 'No edits to grab right now.');
  return h('div', {},
    h('h3', { class: 'jobs-h' }, 'Your edits'),
    cards.length ? h('div', { class: 'list' }, ...cards) : h('p', { class: 'empty' }, 'No edits on you.'),
    h('h3', { class: 'jobs-h' }, 'Open to grab'), grab);
}

// One edit ticket on To edit (F22). Top: Zuhayr's note when he asked for changes. Then the
// deliverable pick (if the title doesn't say), the steps for that folder, Open Raw / Open
// Delivery/<folder>, Delivered (or "Deliver v2"). Folder not made: the plain making line.
function editCard(ctx: Ctx, t: Ticket, e: BoardEdit | undefined, folders: Map<string, TicketFolder> | null, sent: number, today: string, brief?: TicketBrief): HTMLElement {
  const f = folders?.get(t.id);
  const title = e?.title ?? t.title.replace(/ [–-] edit$/i, '');
  const pick = f && !f.slot ? savedPick(t.id) : null;
  const dl = deliveryLink(f, pick);
  const url = f?.folder_url ? dl.url : null;
  const due = e?.due ?? t.due;
  const late = isLate(due, e?.status ?? '', today);
  const changes = !!e?.changes_requested;
  const version = nextVersion(sent, changes);
  const msg = h('p', { class: 'msg' });
  let review: HTMLElement | null = null;
  if (e && (e.status === 'Not started' || e.status === 'In progress')) {
    // The review link starts as this ticket's Delivery folder; a Frame.io or Drive link works too.
    const link = h('input', { type: 'url', inputmode: 'url', value: e.review_link ?? url ?? '', placeholder: 'Review link (MEGA, Frame.io, Drive)', 'aria-label': 'Review link' }) as HTMLInputElement;
    const send = h('button', { type: 'button', class: 'btn small primary', onclick: (async (ev: Event) => {
      const b = ev.currentTarget as HTMLButtonElement;
      b.disabled = true;
      let err = e.status === 'Not started' ? await startEdit(e.id) : null;
      err = err ?? await sendForReview(e.id, link.value);
      if (err) { b.disabled = false; msg.className = 'msg err'; msg.textContent = err; return; }
      ctx.refresh(`${title}: sent for review`);
    }) as EventListener }, 'Send for review');
    // Delivered is the usual way; this is for a Frame.io / Drive link instead.
    review = h('details', { class: 'review-box' }, h('summary', { class: 'linkbtn' }, 'Send another link instead'),
      link, h('div', { class: 'actions' }, send));
  }
  const step = e ? editStatus(e.status) : ticketStatus(t.status);
  return h('div', { class: 'job' + (late ? ' dv-late' : ''), id: 'job-' + t.id },
    h('div', { class: 'row-line' },
      e ? h('button', { type: 'button', class: 'title-btn', onclick: (() => openEditCard(ctx, e.id)) as EventListener }, title) : h('b', {}, title),
      h('span', { class: 'chip ' + (changes ? 'wn' : statusTone(e?.status ?? t.status)) }, changes ? 'Needs changes' : step)),
    // Zuhayr's note goes first: it is what to do next.
    changes && e?.last_note ? h('p', { class: 'eb-note dv-note' }, h('b', {}, `Changes for v${version}: `), e.last_note) : null,
    h('div', { class: 'meta muted' }, [partLabel(t), e?.client ?? t.clients?.name].filter(Boolean).join(' · ')),
    gotIt(ctx, t),
    // The job brief (0048): deliverables with folders, specs, refs, due, revision notes.
    editCardBrief(brief),
    h('div', { class: 'eb-tags' },
      sent ? h('span', { class: 'chip eb-ver' }, e?.status === 'In review' ? `v${sent} sent` : `v${version}`) : null,
      due ? h('span', { class: late ? 'chip late' : 'chip' }, (late ? 'Late · due ' : 'Due ') + shortDate(due)) : h('span', { class: 'chip' }, 'No due date')),
    !folders ? h('p', { class: 'meta muted' }, "Links didn't load. Pull down to try again.")
      : !url ? folderMaking()
      : h('div', {}, f && !f.slot ? slotPicker(t.id, () => ctx.refresh()) : null, uploadSteps(f?.slot ?? pick)),
    // Raw for the footage; Delivered tells Zuhayr and fills the review link (0037, 0040).
    url ? h('div', { class: 'up-row' }, megaLinks(f?.raw_url, dl),
      e?.status === 'In review' ? null : deliveredBtn(ctx, changes ? null : f?.delivered_at, t.id, { label: dl.label, pick, version })) : null,
    review, e?.status === 'In review' ? h('p', { class: 'meta muted' }, `v${sent || 1} sent. Waiting on Zuhayr${ctx.me.role === 'crew' ? ' or Huzaifa' : ''}.`) : null, msg);
}

/** Zuhayr put me on it and I haven't said Got it (0044): the same Got it as Home. */
function gotIt(ctx: Ctx, t: Ticket): HTMLElement | null {
  if (!t.assigned_by || t.seen_at) return null;
  const b = h('button', { type: 'button', class: 'btn small primary' }, 'Got it') as HTMLButtonElement;
  const row = h('div', { class: 'actions mt8 ack' }, h('span', { class: 'meta seen wn' }, 'Zuhayr put you on this.'), b);
  b.onclick = () => {
    b.disabled = true;
    undoable('Got it. Zuhayr sees you saw it.', { apply: () => { row.hidden = true; }, revert: () => { row.hidden = false; b.disabled = false; },
      commit: () => ackTicket(t.id), after: (err) => { if (!err) ctx.refresh(); } });
  };
  return row;
}

// ---------------------------------------------------------------- All tickets (owner / partner)

/** Assigned by Zuhayr: "Seen Fri, Dec 11 · 3:10 PM" or "Not seen yet" (Got it on their Home, 0044). */
export function seenLine(t: Ticket): HTMLElement | null {
  if (!t.assigned_by) return null;
  return t.seen_at ? h('p', { class: 'meta seen ok' }, 'Assigned · seen ' + at(t.seen_at, true))
    : h('p', { class: 'meta seen wn' }, 'Assigned · not seen yet');
}

// Tasks first, then every current ticket split To shoot / To edit, sorted by the saved pick.
async function allTickets(ctx: Ctx, _counts: HubCounts | null): Promise<HTMLElement> {
  const owner = ctx.me.role === 'owner';
  const [tickets, people, tasks, clients, tf] = await Promise.all([listTickets(), crewList(), listTasks(), owner ? clientNames() : Promise.resolve([] as string[]), taskFolders()]);
  const crew = people.filter((p) => p.active && p.role !== 'owner');
  const taskBlock = teamTasks(ctx, tasks, crew, tf);
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name ?? (id ? 'Someone' : 'No one yet');
  const live = tickets.filter((t) => !t.is_test && t.is_current !== false && ['open', 'grabbed', 'in_progress'].includes(t.status));
  const folders = await ticketFolders(live.map((t) => t.id));
  let by: SortBy = savedSort('alltickets');

  const row = (t: Ticket) => {
    const f = folders.get(t.id);
    const msg = h('p', { class: 'msg' });
    const head = h('div', { class: 'row-line' },
      t.shoot_id ? h('button', { type: 'button', class: 'title-btn', onclick: (() => openShoot(ctx, t.shoot_id!, 'jobs')) as EventListener }, t.title) : h('b', {}, t.title),
      h('span', { class: 'chip ' + statusTone(t.status) }, ticketStatus(t.status)));
    const meta = h('div', { class: 'meta muted' }, [partLabel(t), when(t), t.clients?.name ?? NO_CLIENT, t.status === 'open' ? null : nameOf(t.person_id),
      t.uploaded_at ? 'Uploaded' : null, f?.delivered_at ? 'Delivered' : null].filter(Boolean).join(' · '));
    const folder = h('div', {}, pathLine(f?.folder_name),
      f?.folder_url ? h('div', { class: 'up-row' }, megaLinks(f.raw_url ?? f.folder_url, deliveryLink(f))) : null,
      f?.status === 'error' && f.error ? h('p', { class: 'mega-err' }, f.error) : null,
      moveToClient(ctx, f?.folder_name ?? null, f?.store ?? null, f?.ref ?? null, clients));
    const brief = owner && !t.shoot_id && t.part !== 'shoot' ? h('div', { class: 'actions mt8' }, h('button', { type: 'button', class: 'btn small', onclick: (() => void briefSheet(ctx, t.group_id, t.title)) as EventListener }, 'Brief')) : null;
    // Zuhayr: Assign ▾ on every row, open or held (0052). Huzaifa: Offer on open rows (picker.ts).
    const am = owner ? assignControl(ctx, { ticket: t.id, title: t.title, holder: t.status === 'open' ? null : nameOf(t.person_id),
      seen: t.assigned_by ? !!t.seen_at : undefined }) : null;
    if (t.status !== 'open') return h('div', { class: 'job' }, head, meta, seenLine(t), folder, brief, am);

    // Who's free at that time, best fit first, one tap to offer (picker.ts, 0044).
    const find = am ?? h('button', { type: 'button', class: 'btn small', onclick: (() => void openPicker(ctx, { ticket_id: t.id, title: t.title, when: [partLabel(t), when(t), t.place].filter(Boolean).join(' · ') })) as EventListener },
      'Offer');
    return h('div', { class: 'job' }, head, meta, folder, h('div', { class: 'actions mt8 ack' }, find, brief?.firstChild ?? null), msg);
  };

  const key = (t: Ticket) => ({ client: t.clients?.name ?? NO_CLIENT, date: t.day ?? t.due, status: t.status, person: t.status === 'open' ? '' : nameOf(t.person_id) });
  // Grouped under a heading when sorted by client or person; a flat list for date and status.
  const block = (label: string, list: Ticket[]) => {
    const sorted = sortBy(list, by, key);
    const groupOf = (t: Ticket) => (by === 'client' ? key(t).client : by === 'person' ? key(t).person || 'Open' : null);
    const out: HTMLElement[] = [];
    let last: string | null = null;
    for (const t of sorted) {
      const g = groupOf(t);
      if (g !== null && g !== last) { out.push(h('h4', { class: 'client-h' }, g)); last = g; }
      out.push(row(t));
    }
    return h('section', { class: 'mt10' }, h('h3', { class: 'jobs-h' }, `${label} (${list.length})`),
      list.length ? h('div', { class: 'list' }, ...out) : h('p', { class: 'empty' }, 'Nothing here right now.'));
  };
  const shootJobs = live.filter((t) => t.part === 'shoot' || (t.shoot_id !== null && live.some((x) => x.group_id === t.group_id && x.part === 'shoot')));
  const shootIds = new Set(shootJobs.map((t) => t.id));
  const editJobs = live.filter((t) => !shootIds.has(t.id));
  const lists = h('div', {});
  const draw = () => lists.replaceChildren(block('To shoot', shootJobs.filter((t) => t.part === 'shoot')), block('To edit', [...editJobs, ...shootJobs.filter((t) => t.part !== 'shoot')]));
  draw();
  const menu = sortMenu('alltickets', by, (b) => { by = b; draw(); });
  // F68: one place to change tickets. This list is for folders and offers; edit, remove and the
  // To-ticket inbox are on the Tickets page.
  const toTickets = h('button', { type: 'button', class: 'row tap hub-row', onclick: (() => ctx.go('tickets')) as EventListener },
    h('span', { class: 'grow' }, h('b', {}, 'Tickets'), h('span', { class: 'meta block' }, owner ? 'Make, edit, remove, and new bookings to ticket' : 'Every ticket, read only')));
  return h('div', {}, h('div', { class: 'list mt8' }, toTickets), taskBlock, live.length ? h('div', {}, menu, lists) : emptyState('No open or taken tickets right now.', ['Open schedule', () => ctx.go('schedule')]));
}
