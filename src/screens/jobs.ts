// Jobs (0032, Slate): one tab for work to take and work I hold, as segments:
//   Open      open jobs to grab (tickets.ts). The server refuses a grab that overlaps one of
//             my shoots and the card shows "Clashes with <shoot>" (0032 trigger).
//   Offers    parts Zuhayr or Huzaifa offered to me: Accept / Decline.
//   My edits  my edits that aren't delivered; tap opens the card on the edit board.
//   My gear   gear checked out to me, with the due-back date.
// Owner and partner also get "All tickets" (open and taken) with assign controls: Zuhayr
// assigns directly (assign_ticket(), not blocked by a clash but it warns), Huzaifa offers.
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
import { openTicketsView, partLabel, when } from './tickets';
import { openEditCard } from './edits';
import { bookingScreen } from './booking';
import { quoteScreen } from './quote';
import { shortDate } from './fmt';

type Seg = 'open' | 'offers' | 'edits' | 'gear' | 'all' | 'booking' | 'quotes';
let seg: Seg = 'open'; // kept while the app is open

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
  requestAnimationFrame(() => tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));

  let body: HTMLElement;
  try {
    body = await segment(seg, ctx, counts);
  } catch {
    body = h('p', { class: 'empty' }, "This didn't load. Pull down to try again.");
  }
  return h('div', { class: 'jobs' }, h('h2', {}, 'Jobs'), tabs, h('div', { class: 'mt10', id: 'sec-' + seg }, body));
}

async function segment(s: Seg, ctx: Ctx, counts: HubCounts | null): Promise<HTMLElement> {
  const me = ctx.me;
  const toShoot = (id: string) => openShoot(ctx, id, 'jobs');
  switch (s) {
    case 'open':
      return openTicketsView(await listTickets(), (m) => ctx.refresh(m), toShoot);

    case 'offers': {
      const list = await myOffers();
      if (!list.length) return h('p', { class: 'empty' }, 'No offers right now.');
      return h('div', { class: 'list' }, ...list.map((o) => {
        const msg = h('p', { class: 'msg' });
        const answer = (accept: boolean) => async (e: Event) => {
          (e.currentTarget as HTMLButtonElement).disabled = true;
          const [err, r] = await respondOffer(o.offer_id, accept);
          if (err) { msg.className = 'msg err'; msg.textContent = err; return; } // e.g. "Clashes with ..."
          ctx.refresh(!accept ? 'Declined.' : r === 'accepted' ? `It's yours: ${o.title}` : 'This offer has run out.');
        };
        return h('div', { class: 'job' },
          o.shoot_id ? h('button', { type: 'button', class: 'title-btn', onclick: (() => toShoot(o.shoot_id!)) as EventListener }, o.title) : h('b', {}, o.title),
          h('div', { class: 'meta muted' }, [partName(o.part, o.kind), o.day ? longDay(o.day) : null, o.start_time, o.place].filter(Boolean).join(' · ')),
          h('div', { class: 'meta' }, `From ${o.offered_by ?? 'Zuhayr'}`),
          h('div', { class: 'actions' },
            h('button', { type: 'button', class: 'btn small primary', onclick: answer(true) as EventListener }, 'Accept'),
            h('button', { type: 'button', class: 'btn small', onclick: answer(false) as EventListener }, 'Decline')),
          msg);
      }));
    }

    case 'edits': {
      const rows = await editBoard();
      if (!rows) return h('p', { class: 'empty' }, "Edits didn't load. Pull down to try again.");
      const mine = rows.filter((e) => e.person_id === me.id && e.status !== 'Delivered')
        .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
      if (!mine.length) return h('p', { class: 'empty' }, 'No edits on you. Grab one under Open.');
      return h('div', { class: 'list' }, ...mine.map((e) => h('button', { type: 'button', class: 'row tap', onclick: (() => openEditCard(ctx, e.id)) as EventListener },
        h('span', { class: 'grow' }, h('b', {}, e.title), h('span', { class: 'meta block' }, [e.client, e.due ? 'Due ' + shortDate(e.due) : 'No due date'].filter(Boolean).join(' · '))),
        h('span', { class: 'chip ' + statusTone(e.status) }, editStatus(e.status)))));
    }

    case 'gear': {
      const items = await gearDesk();
      if (!items) return h('p', { class: 'empty' }, "Gear didn't load. Pull down to try again.");
      const mine = items.filter((g) => g.holder_id === me.id);
      if (!mine.length) return h('p', { class: 'empty' }, 'No gear out with you.');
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
  const [tickets, people] = await Promise.all([listTickets(), crewList()]);
  const crew = people.filter((p) => p.active && p.role !== 'owner');
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name ?? 'Someone';
  const live = tickets.filter((t) => !t.is_test && t.is_current !== false && ['open', 'grabbed', 'in_progress'].includes(t.status))
    .sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open') || (a.day ?? a.due ?? '9999').localeCompare(b.day ?? b.due ?? '9999'));
  if (!live.length) return h('p', { class: 'empty' }, 'No open or taken tickets right now.');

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
    const assign = h('button', { type: 'button', class: 'btn small primary', onclick: (async (e: Event) => {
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
  return h('div', { class: 'list' }, ...live.map(row));
}
