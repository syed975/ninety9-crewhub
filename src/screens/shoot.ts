// One shoot page: everything for the day. Opened from Shoots, Schedule, Hub and Command
// (?tab=shoots&shoot=<id>, see lib/shootlink.ts). What each person gets is decided by
// shoot_page() in 0020: crew see private clients by job type, first names, no phones and
// only their own check-in; owner/partner see everyone, phones, check-ins and offers.
// No prices anywhere (none are stored).
import { dot, h } from '../lib/dom';
import { grabTicket, onChanges } from '../lib/data';
import { addShot, removeShot, shotChecks, shotList, tickShot, type ShotItem } from '../lib/crew';
import { teamList } from '../lib/hub';
import {
  addComment, checkIn, deleteComment, longDay, offerTicket, partName, respondOffer, setShootInfo, shootPage,
  whoIsFree, withdrawOffer, hourRuns, type OpenSlot, type ShootPage,
} from '../lib/shoots';
import { closeShoot } from '../lib/shootlink';
import type { Ctx } from '../modules/types';
import '../styles/shoots.css';

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const RSVP: Record<string, string> = { yes: 'Yes', no: 'No', maybe: 'Maybe', here: "I'm here", wrapped: 'Wrapped' };

// New comments and offers redraw the page while it's open (the shell only watches the older tables).
let unsub: (() => void) | null = null;

export async function shootPageScreen(ctx: Ctx, id: string): Promise<HTMLElement> {
  const { me } = ctx;
  const p = await shootPage(id);
  const back = h('button', { type: 'button', class: 'btn small back', onclick: (() => closeShoot(ctx)) as EventListener }, 'Back');
  if (!p) {
    return h('div', { class: 'shoot' }, back,
      h('p', { class: 'empty' }, "This shoot can't be opened. It may be over, cancelled, or someone else has it."));
  }
  const canTick = p.on_shoot || p.lead;
  const [items, checks, team, free] = await Promise.all([
    canTick ? shotList([id]) : Promise.resolve([] as ShotItem[]),
    canTick ? shotChecks([id]) : Promise.resolve([]),
    p.lead ? teamList() : Promise.resolve([]),
    p.lead && p.day ? whoIsFree(p.day) : Promise.resolve([]),
  ]);
  const act = async (fn: () => Promise<string | null>, ok: string) => { const err = await fn(); ctx.refresh(err ?? ok); };

  const root = h('div', { class: 'shoot' }, back);

  // ---- head: title, status, when, where
  const status = p.status === 'tentative' ? 'Quoted' : p.status === 'done' ? 'Done' : p.status === 'cancelled' ? 'Cancelled' : 'Confirmed';
  root.append(h('h2', { class: 'shoot-title' }, p.title),
    h('div', { class: 'actions' }, h('span', { class: 'chip on' }, status), p.kind ? h('span', { class: 'chip' }, p.kind) : null,
      p.client ? h('span', { class: 'chip' }, p.client) : null));

  const whenRows: HTMLElement[] = [
    fact('Date', p.day ? longDay(p.day) : 'No date yet'),
    fact('Call time', p.call_time || 'Same as start'),
    fact('Time', [p.start_time, p.end_time].filter(Boolean).join('–') || 'Not set'),
  ];
  if (p.place) {
    const q = encodeURIComponent(p.place);
    whenRows.push(fact('Place', p.place), h('div', { class: 'actions mt8' },
      h('a', { class: 'btn small', href: `https://maps.apple.com/?q=${q}`, target: '_blank', rel: 'noopener' }, 'Apple Maps'),
      h('a', { class: 'btn small', href: `https://www.google.com/maps/search/?api=1&query=${q}`, target: '_blank', rel: 'noopener' }, 'Google Maps')));
  } else {
    whenRows.push(fact('Place', p.private && !p.on_shoot ? 'Shown once you have the shoot' : 'Not set'));
  }
  root.append(h('section', { class: 'section facts', id: 'sec-when' }, ...whenRows));

  // ---- my offer (crew): accept / decline
  const mine = p.offers.find((o) => o.person_id === me.id && o.status === 'offered');
  if (mine) {
    const slot = p.open.find((s) => s.ticket_id === mine.ticket_id);
    root.append(h('section', { class: 'section offer' },
      h('b', {}, `You're offered ${slot ? partName(slot.part, slot.kind).toLowerCase() : 'a spot'} on this shoot`),
      h('div', { class: 'meta muted' }, 'Open until ' + time(mine.expires_at) + (p.day ? ', ' + longDay(p.day) : '')),
      h('div', { class: 'actions mt8' },
        h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
          const [err, r] = await respondOffer(mine.id, true);
          ctx.refresh(err ?? (r === 'accepted' ? "It's yours." : 'This offer has run out.'));
        }) as EventListener }, 'Accept'),
        h('button', { type: 'button', class: 'btn', onclick: (async () => {
          const [err] = await respondOffer(mine.id, false);
          ctx.refresh(err ?? 'Declined.');
        }) as EventListener }, 'Decline'))));
  }

  // ---- check-in (on the day, people on the shoot)
  const meOn = p.crew.find((c) => c.person_id === me.id);
  if (meOn && p.is_today) {
    root.append(h('section', { class: 'section', id: 'sec-checkin' }, meOn.checked_in_at
      ? h('p', { class: 'checked' }, "Checked in at " + time(meOn.checked_in_at))
      : h('button', { type: 'button', class: 'btn primary big', onclick: (() => act(() => checkIn(id), 'Checked in.')) as EventListener }, "I'm here")));
  }

  // ---- crew on it
  root.append(h('section', { class: 'section', id: 'sec-crew' }, h('h3', {}, 'Crew'),
    p.crew.length ? h('div', { class: 'list' }, ...p.crew.map((c) => crewRow(c, p))) : h('p', { class: 'empty' }, 'No one on it yet.')));

  // ---- open slots: crew grab, owner/partner offer to someone
  if (p.open.length) {
    root.append(h('section', { class: 'section', id: 'sec-open' }, h('h3', {}, 'Open'),
      h('div', { class: 'list' }, ...p.open.map((s) => openRow(s, p, team, free, ctx)))));
  }
  if (p.lead) {
    const past = p.offers.filter((o) => o.status !== 'offered').slice(0, 6);
    if (past.length) root.append(h('p', { class: 'meta muted' }, 'Earlier offers: ' +
      past.map((o) => `${o.name} ${o.status}`).join(', ')));
  }

  // ---- shot list: crew on it tick their own copy; owner/partner add and remove
  if (canTick) {
    const tick = (i: ShotItem) => {
      const done = checks.find((c) => c.item_id === i.id && c.person_id === me.id);
      const box = h('input', { type: 'checkbox', 'aria-label': i.item }) as HTMLInputElement;
      box.checked = !!done?.done;
      box.disabled = !p.on_shoot;
      box.onchange = () => act(() => tickShot(me.id, i, box.checked, done), box.checked ? 'Ticked.' : 'Unticked.');
      const by = p.lead ? checks.filter((c) => c.item_id === i.id && c.done).length : 0;
      return h('label', { class: 'cbx' }, box, ' ', i.item,
        p.lead && by ? h('span', { class: 'meta muted' }, ` (${by} ticked)`) : null,
        p.lead ? h('button', { type: 'button', class: 'btn small', 'aria-label': 'Remove ' + i.item,
          onclick: ((e: Event) => { e.preventDefault(); void act(() => removeShot(i.id), 'Removed.'); }) as EventListener }, 'Remove') : null);
    };
    const add = p.lead ? (() => {
      const input = h('input', { placeholder: 'Add a shot', 'aria-label': 'Add a shot', maxlength: '200' }) as HTMLInputElement;
      return h('div', { class: 'actions mt8' }, input, h('button', { type: 'button', class: 'btn small', onclick: (() => {
        if (input.value.trim()) void act(() => addShot(id, input.value, items.length), 'Added.');
      }) as EventListener }, 'Add'));
    })() : null;
    root.append(h('section', { class: 'section', id: 'sec-shots' }, h('h3', {}, `Shot list (${items.length})`),
      items.length ? h('div', { class: 'stack' }, ...items.map(tick)) : h('p', { class: 'empty' }, 'No shot list yet.'), add));
  }

  // ---- gear with the crew on this shoot
  if (canTick) {
    root.append(h('section', { class: 'section', id: 'sec-gear' }, h('h3', {}, 'Gear'),
      p.gear.length ? h('div', { class: 'list' }, ...p.gear.map((g) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, g.name), g.note ? h('div', { class: 'meta' }, g.note) : null),
        h('span', { class: 'meta' }, g.holder))))
        : h('p', { class: 'empty' }, 'No gear checked out to the crew on this shoot.')));
  }

  // ---- notes (owner/partner edit call time + notes)
  if (canTick) {
    const sec = h('section', { class: 'section', id: 'sec-notes' }, h('h3', {}, 'Notes'),
      p.notes ? h('p', { class: 'notes' }, p.notes) : h('p', { class: 'empty' }, 'No notes.'));
    if (p.lead) {
      const call = h('input', { placeholder: 'Call time (1:30 PM)', 'aria-label': 'Call time', maxlength: '20', value: p.call_time ?? '' }) as HTMLInputElement;
      const notes = h('textarea', { 'aria-label': 'Notes for crew', placeholder: 'Parking, contact on site, what to wear', maxlength: '2000' }) as HTMLTextAreaElement;
      notes.value = p.notes ?? '';
      sec.append(h('details', { class: 'fold' }, h('summary', {}, 'Edit call time and notes'),
        h('div', { class: 'stack mt8' }, call, notes,
          h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => setShootInfo(id, call.value, notes.value), 'Saved.')) as EventListener }, 'Save'))));
    }
    root.append(sec);
  }

  // ---- delivery
  if (canTick && p.delivery.length) {
    root.append(h('section', { class: 'section', id: 'sec-delivery' }, h('h3', {}, 'Delivered'),
      h('div', { class: 'links' }, ...p.delivery.filter((u) => /^https:\/\//i.test(u)).map((u) =>
        h('a', { class: 'link', href: u, target: '_blank', rel: 'noopener' }, h('b', {}, 'Open in MEGA'), h('span', {}, u.replace(/^https:\/\//, '').slice(0, 40)))))));
  }

  // ---- comments
  if (canTick) root.append(thread(p, ctx));

  unsub?.();
  unsub = onChanges(['shoot_comments', 'ticket_offers'], () => {
    if (!root.isConnected) { unsub?.(); unsub = null; return; }
    const typing = document.activeElement;
    if (typing && root.contains(typing) && /^(INPUT|TEXTAREA|SELECT)$/.test(typing.tagName)) return;
    ctx.refresh();
  });
  return root;
}

const fact = (label: string, value: string) => h('div', { class: 'fact' }, h('span', { class: 'meta muted' }, label), h('b', {}, value));

function crewRow(c: ShootPage['crew'][number], p: ShootPage): HTMLElement {
  const state = c.checked_in_at ? 'Here ' + time(c.checked_in_at) : c.status === 'done' ? 'Wrapped' : c.rsvp ? RSVP[c.rsvp] ?? c.rsvp : null;
  const tel = c.phone?.replace(/[^\d+]/g, '');
  return h('div', { class: 'row' },
    h('div', { class: 'grow' }, h('b', {}, dot(c.color), ' ', c.name), h('div', { class: 'meta' }, c.kinds.join(', '))),
    p.lead || c.person_id === p.me ? (state ? h('span', { class: c.checked_in_at ? 'chip on' : 'chip' }, state) : h('span', { class: 'meta' }, 'No answer')) : null,
    p.lead && tel ? h('div', { class: 'actions' },
      h('a', { class: 'btn small', href: 'sms:' + tel, 'aria-label': 'Text ' + c.name }, 'Text'),
      h('a', { class: 'btn small', href: 'tel:' + tel, 'aria-label': 'Call ' + c.name }, 'Call')) : null);
}

// An open part. Crew: Grab. Owner/partner: who it's offered to, and offer it to someone
// (free people that day first, from Availability).
function openRow(s: OpenSlot, p: ShootPage, team: { id: string; name: string; role: string }[], free: { person_id: string; free: number[]; booked: string[] }[], ctx: Ctx): HTMLElement {
  const msg = h('p', { class: 'msg' });
  const label = partName(s.part, s.kind) + (s.est_hours ? ` · ~${s.est_hours}h` : '');
  if (!p.lead) {
    return h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, label)),
      h('button', { type: 'button', class: 'btn small primary', onclick: (async (e: Event) => {
        (e.currentTarget as HTMLButtonElement).disabled = true;
        const err = await grabTicket(s.ticket_id, false);
        ctx.refresh(err ?? 'Got it.');
      }) as EventListener }, 'Grab'));
  }
  const offers = p.offers.filter((o) => o.ticket_id === s.ticket_id && o.status === 'offered');
  const taken = new Set(p.crew.map((c) => c.person_id));
  const freeIds = new Set(free.filter((f) => f.free.length && !f.booked.length).map((f) => f.person_id));
  const people = team.filter((t) => t.role !== 'owner' && !taken.has(t.id) && !offers.some((o) => o.person_id === t.id))
    .sort((a, b) => Number(freeIds.has(b.id)) - Number(freeIds.has(a.id)) || a.name.localeCompare(b.name));
  const pick = h('select', { class: 'small', 'aria-label': 'Offer to' }, h('option', { value: '' }, 'Offer to...'),
    ...people.map((t) => {
      const f = free.find((x) => x.person_id === t.id);
      const note = f?.booked.length ? ' (booked)' : f?.free.length ? ` (free ${hourRuns(f.free)})` : '';
      return h('option', { value: t.id }, t.name + note);
    })) as HTMLSelectElement;
  const send = h('button', { type: 'button', class: 'btn small', onclick: (async () => {
    if (!pick.value) { msg.className = 'msg err'; msg.textContent = 'Pick someone first.'; return; }
    const err = await offerTicket(s.ticket_id, pick.value);
    ctx.refresh(err ?? 'Offer sent.');
  }) as EventListener }, 'Offer');
  return h('div', { class: 'job' }, h('b', {}, label),
    offers.length ? h('div', { class: 'list mt8' }, ...offers.map((o) => h('div', { class: 'row-line' },
      h('span', { class: 'meta' }, `Offered to ${o.name}, waiting`),
      h('button', { type: 'button', class: 'btn small', onclick: (async () => ctx.refresh((await withdrawOffer(o.id)) ?? 'Offer taken back.')) as EventListener }, 'Take back'))))
      : null,
    p.status === 'tentative' ? h('p', { class: 'meta muted mt8' }, 'Quoted shoots can be offered once they are confirmed.')
      : h('div', { class: 'actions mt8' }, pick, send),
    msg);
}

function thread(p: ShootPage, ctx: Ctx): HTMLElement {
  const ta = h('textarea', { 'aria-label': 'Write to the crew on this shoot', placeholder: 'Write to the crew on this shoot', maxlength: '2000' }) as HTMLTextAreaElement;
  const msg = h('p', { class: 'msg' });
  return h('section', { class: 'section', id: 'sec-thread' }, h('h3', {}, 'Thread'),
    p.comments.length ? h('div', { class: 'thread' }, ...p.comments.map((c) => h('div', { class: 'comment' },
      h('div', { class: 'row-line' }, h('b', {}, dot(c.color), ' ', c.person_id === p.me ? 'You' : c.name),
        h('span', { class: 'meta muted' }, new Date(c.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))),
      h('p', {}, c.body),
      c.person_id === p.me || ctx.me.role === 'owner' ? h('button', { type: 'button', class: 'linkbtn', onclick: (async () => {
        if (confirm('Delete this message?')) ctx.refresh((await deleteComment(c.id)) ?? 'Deleted.');
      }) as EventListener }, 'Delete') : null)))
      : h('p', { class: 'empty' }, 'No messages yet. Only the crew on this shoot, Zuhayr and Huzaifa see this.'),
    h('div', { class: 'stack mt8' }, ta, h('button', { type: 'button', class: 'btn small', onclick: (async () => {
      if (!ta.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Write something first.'; return; }
      ctx.refresh((await addComment(p.id, ctx.me.id, ta.value)) ?? 'Sent.');
    }) as EventListener }, 'Send')), msg);
}
