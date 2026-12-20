// One shoot page: everything for the day. Opened from Shoots, Schedule, Hub and Command
// (?tab=shoots&shoot=<id>, see lib/shootlink.ts). What each person gets is decided by
// shoot_page() in 0020: crew see private clients by job type, first names, no phones and
// only their own check-in; owner/partner see everyone, phones, check-ins and offers.
// No prices anywhere (none are stored).
// 0031 adds: Got it on the call time (crew; owner/partner see who has confirmed), a parking
// note, and offline-safe "I'm here" and Got it (lib/outbox.ts). Decline asks once.
import { openPicker } from './picker';
import { assignControl } from './assignmenu';
import { dot, h } from '../lib/dom';
import { ask } from '../lib/ask';
import { pending, QUEUED } from '../lib/outbox';
import { grabTicket, onChanges } from '../lib/data';
import { addShot, removeShot, shotChecks, shotList, tickShot, type ShotItem } from '../lib/crew';
import { teamList } from '../lib/hub';
import {
  addComment, checkIn, confirmCall, deleteComment, longDay, partName, respondOffer, setParking, setShootInfo,
  shootExtras, shootPage, whoIsFree, withdrawOffer, centralToday, type FieldResult, type OpenSlot, type ShootPage,
  type ShootExtras,
} from '../lib/shoots';
import { closeShoot } from '../lib/shootlink';
import { shootFolder, type ShootFolder } from '../lib/mega';
import { clientNames } from '../lib/data';
import { folderSection } from './shootfolder';
import { briefSection } from './brief';
import type { Ctx } from '../modules/types';
import '../styles/shoots.css';
import '../styles/field.css';
import { shootStatus } from '../lib/status';
import { ago, clock } from '../lib/when';

const time = (iso: string) => clock(iso);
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
  const [items, checks, team, free, x, folder, clients] = await Promise.all([
    canTick ? shotList([id]) : Promise.resolve([] as ShotItem[]),
    canTick ? shotChecks([id]) : Promise.resolve([]),
    p.lead ? teamList() : Promise.resolve([]),
    p.lead && p.day ? whoIsFree(p.day) : Promise.resolve([]),
    shootExtras(id),
    canTick ? shootFolder(id) : Promise.resolve(null as ShootFolder | null),
    // Zuhayr: client names for "Move to client" on an _Inbox folder (0036).
    ctx.me.role === 'owner' ? clientNames() : Promise.resolve(undefined),
  ]);
  const act = async (fn: () => Promise<string | null>, ok: string) => { const err = await fn(); ctx.refresh(err ?? ok); };
  // Field taps that may be queued offline.
  const field = async (fn: () => Promise<FieldResult>, ok: string) => { const r = await fn(); ctx.refresh(r.error ?? (r.queued ? QUEUED : ok)); };

  const root = h('div', { class: 'shoot' }, back);

  // ---- head: title, status, when, where
  const status = shootStatus(p.status, p.crew.length > 0);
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
  if (x?.parking) whenRows.push(fact('Parking', x.parking));
  root.append(h('section', { class: 'section facts', id: 'sec-when' }, ...whenRows));
  const call = callSection(p, x, me.id, field);
  if (call) root.append(call);
  // ---- job brief (0048): Zuhayr's editor, crew's What to do, or an open job's summary
  const brief = await briefSection(ctx, p).catch(() => null);
  if (brief) root.append(brief);

  // ---- my offer (crew): accept / decline
  const mine = p.offers.find((o) => o.person_id === me.id && o.status === 'offered');
  if (mine) {
    const slot = p.open.find((s) => s.ticket_id === mine.ticket_id);
    root.append(h('section', { class: 'section offer' },
      h('b', {}, `You're offered ${slot ? partName(slot.part, slot.kind).toLowerCase() : 'a ticket'} on this shoot`),
      h('div', { class: 'meta muted' }, 'Open until ' + time(mine.expires_at) + (p.day ? ', ' + longDay(p.day) : '')),
      h('div', { class: 'actions mt8' },
        h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
          const [err, r] = await respondOffer(mine.id, true);
          ctx.refresh(err ?? (r === 'accepted' ? "It's yours." : 'This offer has run out.'));
        }) as EventListener }, 'Accept'),
        h('button', { type: 'button', class: 'btn', onclick: (async () => {
          if (!(await ask('Decline this shoot?', 'Decline', 'It goes back to Zuhayr to offer to someone else.'))) return;
          const [err] = await respondOffer(mine.id, false);
          ctx.refresh(err ?? 'Declined.');
        }) as EventListener }, 'Decline'))));
  }

  // ---- check-in (on the day, people on the shoot)
  const meOn = p.crew.find((c) => c.person_id === me.id);
  if (meOn && p.is_today) {
    const queued = pending(me.id, 'check_in', id)[0];
    root.append(h('section', { class: 'section', id: 'sec-checkin' }, meOn.checked_in_at
      ? h('p', { class: 'checked' }, "Checked in at " + time(meOn.checked_in_at))
      : queued ? h('div', {}, h('p', { class: 'checked' }, 'Checked in at ' + time(queued.at)), queuedNote())
        : h('button', { type: 'button', class: 'btn primary big', onclick: (() => field(() => checkIn(me.id, id), 'Checked in.')) as EventListener }, "I'm here")));
  }

  // ---- MEGA footage folder (0035)
  const fsec = canTick ? folderSection(folder, id, p.status, ctx, clients) : null;
  if (fsec) root.append(fsec);

  // ---- crew on it
  // Zuhayr: Assign ▾ for every part of this shoot (0052): holder, seen, move or unassign.
  root.append(h('section', { class: 'section', id: 'sec-crew' }, h('div', { class: 'row-line' }, h('h3', {}, 'Crew'),
    assignControl(ctx, { shoot: p.id, title: p.title, holder: p.crew.length ? p.crew.map((c) => c.name.split(' ')[0]).join(', ') : null })),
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
          onclick: (async (e: Event) => { e.preventDefault(); if (await ask(`Remove "${i.item}" from the shot list?`, 'Remove')) void act(() => removeShot(i.id), 'Removed.'); }) as EventListener }, 'Remove') : null);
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
      const notes = h('textarea', { 'aria-label': 'Notes for crew', placeholder: 'Contact on site, what to wear', maxlength: '2000' }) as HTMLTextAreaElement;
      notes.value = p.notes ?? '';
      const park = h('input', { placeholder: 'Parking (where to park, gate code)', 'aria-label': 'Parking', maxlength: '500', value: x?.parking ?? '' }) as HTMLInputElement;
      sec.append(h('details', { class: 'fold' }, h('summary', {}, 'Edit call time, parking and notes'),
        h('div', { class: 'stack mt8' }, call, park, notes,
          h('p', { class: 'meta muted' }, 'Changing the call time asks the crew to tap Got it again.'),
          h('button', { type: 'button', class: 'btn small', onclick: (() => act(async () =>
            (await setShootInfo(id, call.value, notes.value)) ?? (park.value.trim() !== (x?.parking ?? '') ? setParking(id, park.value) : null), 'Saved.')) as EventListener }, 'Save'))));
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
  unsub = onChanges(['shoot_comments', 'ticket_offers', 'shoot_confirms'], () => {
    if (!root.isConnected) { unsub?.(); unsub = null; return; }
    const typing = document.activeElement;
    if (typing && root.contains(typing) && /^(INPUT|TEXTAREA|SELECT)$/.test(typing.tagName)) return;
    ctx.refresh();
  });
  return root;
}

const queuedNote = () => h('p', { class: 'meta queued' }, 'Saved on this phone. Sends when you are back online.');

// Call time: crew on the shoot tap Got it; owner/partner see who has and hasn't. A confirm
// counts only for the call time on screen now (call_key, 0031): change it and they're asked again.
function callSection(p: ShootPage, x: ShootExtras | null, me: string, field: (fn: () => Promise<FieldResult>, ok: string) => Promise<void>): HTMLElement | null {
  if (!x || p.status === 'cancelled' || p.status === 'done' || !p.day || p.day < centralToday()) return null;
  const callText = `${p.call_time || p.start_time || 'Time not set'}, ${longDay(p.day)}`;
  const rows: (HTMLElement | null)[] = [];
  if (x.must_confirm) {
    const queued = pending(me, 'confirm', p.id).find((o) => o.seen === x.call_key);
    rows.push(x.confirmed_at
      ? h('p', { class: 'checked' }, `Call ${callText}. You confirmed at ${time(x.confirmed_at)}.`)
      : queued ? h('div', {}, h('p', { class: 'checked' }, `Call ${callText}. Got it.`), queuedNote())
        : h('div', { class: 'stack' },
          h('p', {}, h('b', {}, `Call ${callText}`)),
          x.call_changed ? h('p', { class: 'meta call-changed' }, 'The call time changed. Tap Got it again.') : null,
          h('button', { type: 'button', class: 'btn primary big', onclick: ((e: Event) => {
            (e.currentTarget as HTMLButtonElement).disabled = true;
            void field(() => confirmCall(me, p.id, x.call_key), 'Got it. Zuhayr can see you confirmed.');
          }) as EventListener }, 'Got it')));
  }
  if (p.lead && x.confirms.length) {
    const yes = x.confirms.filter((c) => c.ok).map((c) => c.name);
    const no = x.confirms.filter((c) => !c.ok).map((c) => c.name);
    rows.push(h('p', { class: 'confirm-line' },
      h('span', { class: 'ok' }, 'Confirmed: ' + (yes.join(', ') || 'no one yet')),
      no.length ? h('span', { class: 'not' }, ' · Not yet: ' + no.join(', ')) : null));
  }
  return rows.length ? h('section', { class: 'section', id: 'sec-call' }, h('h3', {}, 'Call time'), ...rows) : null;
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
// (the picker: free people at that time first, from Availability).
function openRow(s: OpenSlot, p: ShootPage, _team: { id: string; name: string; role: string }[], _free: { person_id: string; free: number[]; booked: string[] }[], ctx: Ctx): HTMLElement {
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
  // Who's free at that time, best fit first: one tap to assign (Zuhayr) or offer (picker.ts, 0044).
  // Zuhayr: Assign ▾ (0052). Huzaifa: Offer through the picker (who's free at that time, best fit first).
  const find = assignControl(ctx, { ticket: s.ticket_id, title: `${p.title} · ${label}` })
    ?? h('button', { type: 'button', class: 'btn small', onclick: (() => void openPicker(ctx, { ticket_id: s.ticket_id, title: `${p.title} · ${label}`,
      when: [p.day ? longDay(p.day) : null, p.start_time].filter(Boolean).join(' · ') })) as EventListener }, 'Offer');
  return h('div', { class: 'job' }, h('b', {}, label),
    offers.length ? h('div', { class: 'list mt8' }, ...offers.map((o) => h('div', { class: 'row-line' },
      h('span', { class: 'meta' }, `Offered to ${o.name}, waiting`),
      h('button', { type: 'button', class: 'btn small', onclick: (async () => ctx.refresh((await withdrawOffer(o.id)) ?? 'Offer taken back.')) as EventListener }, 'Take back'))))
      : null,
    p.status === 'tentative' ? h('p', { class: 'meta muted mt8' }, 'Inquiry shoots can be offered once they are booked.')
      : h('div', { class: 'actions mt8 ack' }, find),
    msg);
}

function thread(p: ShootPage, ctx: Ctx): HTMLElement {
  const ta = h('textarea', { 'aria-label': 'Write to the crew on this shoot', placeholder: 'Write to the crew on this shoot', maxlength: '2000' }) as HTMLTextAreaElement;
  const msg = h('p', { class: 'msg' });
  return h('section', { class: 'section', id: 'sec-thread' }, h('h3', {}, 'Thread'),
    p.comments.length ? h('div', { class: 'thread' }, ...p.comments.map((c) => h('div', { class: 'comment' },
      h('div', { class: 'row-line' }, h('b', {}, dot(c.color), ' ', c.person_id === p.me ? 'You' : c.name),
        h('span', { class: 'meta muted' }, ago(c.at))),
      h('p', {}, c.body),
      c.person_id === p.me || ctx.me.role === 'owner' ? h('button', { type: 'button', class: 'linkbtn', onclick: (async () => {
        if (await ask('Delete this message?', 'Delete')) ctx.refresh((await deleteComment(c.id)) ?? 'Deleted.');
      }) as EventListener }, 'Delete') : null)))
      : h('p', { class: 'empty' }, 'No messages yet. Only the crew on this shoot, Zuhayr and Huzaifa see this.'),
    h('div', { class: 'stack mt8' }, ta, h('button', { type: 'button', class: 'btn small', onclick: (async () => {
      if (!ta.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Write something first.'; return; }
      ctx.refresh((await addComment(p.id, ctx.me.id, ta.value)) ?? 'Sent.');
    }) as EventListener }, 'Send')), msg);
}
