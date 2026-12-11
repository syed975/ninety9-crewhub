// Jobs (0032, Slate): one tab for work to take and work I hold, as segments:
//   Open      open jobs to grab (tickets.ts). The server refuses a grab that overlaps one of
//             my shoots and the card shows "Clashes with <shoot>" (0032 trigger).
//   Offers    parts Zuhayr or Huzaifa offered to me: Accept / Decline.
//   My edits  my edits that aren't delivered; tap opens the card on the edit board.
//   My gear   gear checked out to me, with the due-back date.
// Owner and partner also get "All tickets" (open and taken) with assign controls: Zuhayr
// assigns directly (assign_ticket(), not blocked by a clash but it warns), Huzaifa offers.
// Tasks (0036): "My tasks" sits on top of Open for whoever has one; All tickets starts with
// the team's tasks and the New task sheet (tasks.ts). Both are #sec-tasks, so a task
// notification (?tab=jobs&section=tasks) scrolls to them.
// Owner only: Booking intake and Quotes (their own screens, shown here as segments).
// Only the open segment's data is loaded. Counts come from hub_counts() (one call).
import { h } from '../lib/dom';
import { listTickets, crewList, type Ticket } from '../lib/data';
import { editBoard } from '../lib/editboard';
import { gearDesk } from '../lib/gear';
import { myOffers, offerTicket, partName, respondOffer, longDay } from '../lib/shoots';
import { openShoot } from '../lib/shootlink';
import { assignTicket, hubCounts, type HubCounts } from '../lib/hubs';
import { editStatus, statusTone, ticketStatus } from '../lib/status';
import type { Ctx } from '../modules/types';
import { byClient, NO_CLIENT, openTicketsView, partLabel, when } from './tickets';
import { openEditCard } from './edits';
import { bookingScreen } from './booking';
import { quoteScreen } from './quote';
import { shortDate } from './fmt';
import { emptyState, segScroller } from './ui';
import { undoable } from '../lib/undo';
import { ask } from '../lib/ask';
import { listTasks } from '../lib/tasks';
import { myTasks, teamTasks } from './tasks';

type Seg = 'open' | 'offers' | 'edits' | 'gear' | 'all' | 'booking' | 'quotes';
let seg: Seg = 'open'; // kept while the app is open

/** Open Jobs on a segment (Home's task rows open the team list or my tasks). */
export function jobsAt(s: Seg): void { seg = s; }

export async function jobsScreen(ctx: Ctx): Promise<HTMLElement> {
  const role = ctx.me.role;
  const lead = role !== 'crew';
  const owner = role === 'owner';
  const counts = await hubCounts();
  const segs: [Seg, string, number | undefined][] = [
    ['open', 'Open', counts?.jobs],
    ['offers', 'Offers', counts?.offers],
    ['edits', 'My edits', counts?.edits],
    ['gear', 'My gear', counts?.gear],
    ...(lead ? [['all', 'All tickets', counts?.taken] as [Seg, string, number | undefined]] : []),
    ...(owner ? [['booking', 'Booking intake', counts?.booking], ['quotes', 'Quotes', counts?.money?.quotes]] as [Seg, string, number | undefined][] : []),
  ];
  if (!segs.some(([k]) => k === seg)) seg = 'open';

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
    case 'open': {
      const [tickets, tasks] = await Promise.all([listTickets(), listTasks()]);
      const mine = myTasks(ctx, tasks ?? []);
      let view = openTicketsView(tickets, (m) => ctx.refresh(m), toShoot, me.role !== 'crew');
      // Nothing open: say what to do next (keep your week set so Zuhayr can offer you shoots).
      if (view.querySelector('.empty')) view = emptyState('No open jobs right now. Keep next week\'s availability set so you get offers.', ['Set availability', () => ctx.go('avail')]);
      return mine ? h('div', {}, mine, h('h3', {}, 'Open jobs'), view) : view;
    }

    case 'offers': {
      const list = await myOffers();
      if (!list.length) return emptyState('No offers right now.', ['See open jobs', () => { seg = 'open'; ctx.refresh(); }]);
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

    case 'edits': {
      const rows = await editBoard();
      if (!rows) return h('p', { class: 'empty' }, "Edits didn't load. Pull down to try again.");
      const mine = rows.filter((e) => e.person_id === me.id && e.status !== 'Delivered')
        .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
      if (!mine.length) return emptyState('No edits on you.', ['Find an edit to grab', () => { seg = 'open'; ctx.refresh(); }]);
      return h('div', { class: 'list' }, ...mine.map((e) => h('button', { type: 'button', class: 'row tap', onclick: (() => openEditCard(ctx, e.id)) as EventListener },
        h('span', { class: 'grow' }, h('b', {}, e.title), h('span', { class: 'meta block' }, [e.client, e.due ? 'Due ' + shortDate(e.due) : 'No due date'].filter(Boolean).join(' · '))),
        h('span', { class: 'chip ' + statusTone(e.status) }, editStatus(e.status)))));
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

// Every current ticket, open first, then taken. Zuhayr: Assign (direct) or Offer. Huzaifa: Offer.
async function allTickets(ctx: Ctx, _counts: HubCounts | null): Promise<HTMLElement> {
  const owner = ctx.me.role === 'owner';
  const [tickets, people, tasks] = await Promise.all([listTickets(), crewList(), listTasks()]);
  const crew = people.filter((p) => p.active && p.role !== 'owner');
  // Tasks first (late ones on top), then every ticket grouped by client.
  const taskBlock = teamTasks(ctx, tasks, crew);
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name ?? 'Someone';
  const live = tickets.filter((t) => !t.is_test && t.is_current !== false && ['open', 'grabbed', 'in_progress'].includes(t.status))
    .sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open') || (a.day ?? a.due ?? '9999').localeCompare(b.day ?? b.due ?? '9999'));
  if (!live.length) return h('div', {}, taskBlock, emptyState('No open or taken tickets right now.', ['Open schedule', () => ctx.go('schedule')]));

  const row = (t: Ticket) => {
    const msg = h('p', { class: 'msg' });
    const head = h('div', { class: 'row-line' },
      t.shoot_id ? h('button', { type: 'button', class: 'title-btn', onclick: (() => openShoot(ctx, t.shoot_id!, 'jobs')) as EventListener }, t.title) : h('b', {}, t.title),
      h('span', { class: 'chip ' + statusTone(t.status) }, ticketStatus(t.status)));
    const meta = h('div', { class: 'meta muted' }, [partLabel(t), when(t), t.clients?.name, t.status === 'open' ? null : nameOf(t.person_id)].filter(Boolean).join(' · '));
    if (t.status !== 'open') return h('div', { class: 'job' }, head, meta);

    const pick = h('select', { class: 'small', 'aria-label': `Who for ${t.title}` }, h('option', { value: '' }, 'Pick someone'),
      ...crew.map((p) => h('option', { value: p.id }, p.name))) as HTMLSelectElement;
    const need = () => { if (pick.value) return true; msg.className = 'msg err'; msg.textContent = 'Pick someone first.'; return false; };
    const assign = h('button', { type: 'button', class: 'btn small', onclick: (async (e: Event) => {
      if (!need()) return;
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      const [err, clash] = await assignTicket(t.id, pick.value);
      if (err) { msg.className = 'msg err'; msg.textContent = err; btn.disabled = false; return; }
      ctx.refresh(clash ? `Assigned. Heads up: clashes with ${clash}.` : `Assigned to ${nameOf(pick.value)}.`);
    }) as EventListener }, 'Assign');
    const offer = h('button', { type: 'button', class: 'btn small', onclick: (async (e: Event) => {
      if (!need()) return;
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      const err = await offerTicket(t.id, pick.value);
      if (err) { msg.className = 'msg err'; msg.textContent = err; btn.disabled = false; return; }
      ctx.refresh(`Offered to ${nameOf(pick.value)}.`);
    }) as EventListener }, 'Offer');
    return h('div', { class: 'job' }, head, meta, h('div', { class: 'actions mt8' }, pick, owner ? assign : null, offer), msg);
  };
  // Group by client (A to Z, "No client" last), dates inside each group.
  const groups = new Map<string, Ticket[]>();
  for (const t of live) { const c = t.clients?.name || NO_CLIENT; groups.set(c, [...(groups.get(c) ?? []), t]); }
  const order = [...groups.keys()].map((client) => ({ client })).sort(byClient);
  return h('div', {}, taskBlock, h('h3', {}, 'Tickets'),
    h('div', { class: 'list' }, ...order.flatMap(({ client }) => [h('h3', { class: 'client-h' }, client), ...groups.get(client)!.map(row)])));
}
