// Grey tickets and Needs crew on the owner's Schedule (0065).
//   Grey ticket  a booking proposal on its date: "From texts · not confirmed", the app it came from,
//                who, time, place, type and the quoted line, a clash chip. Unassigned = grey; once
//                assigned it takes that person's color but keeps the dashed edge until confirmed.
//                Confirm (the Finalize sheet → real shoot + tickets; the assignee stays on), Edit
//                (date / time / place / type), Not a shoot (Undo 5 s), Assign ▾ (anyone, free first).
//   Needs crew   a shoot with an open shoot part: suggested people as one-tap buttons (Undo 5 s) and
//                Assign ▾ for anyone else; an agent's crew question for that shoot shows here too.
import '../styles/schedgrey.css';
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { toast, undoable } from '../lib/undo';
import { decideProposal, ownerAssign } from '../lib/remote';
import { reportSet } from '../lib/feed';
import { whoIsFree } from '../lib/shoots';
import { assignGrey, editGrey, optLabel, type CrewAsk, type Grey, type NeedsCrew } from '../lib/schedgrey';
import { assignControl } from './assignmenu';
import { day as dayLabel } from '../lib/when';
import type { Ctx } from '../modules/types';

const SAFE = /^#[0-9a-f]{3,8}$/i;
const first = (n: string | null | undefined) => (n ?? '').split(' ')[0];

/** The person's color on a card: a CSS variable through CSSOM (no style attribute, CSP). */
function tint(el: HTMLElement, color: string | null | undefined): void {
  if (color && SAFE.test(color.trim())) { el.style.setProperty('--who', color.trim()); el.classList.add('tinted'); }
}

/** Pick anyone for a grey ticket: free that day first ("free"), busy ones marked but pickable, Unassign. */
async function pickPerson(g: Grey): Promise<string | null | undefined> {
  const rows = g.day ? await whoIsFree(g.day) : [];
  const hour = /^(\d{1,2})(?::\d{2})?\s*(am|pm)?/i.exec(g.start_time ?? '');
  const hr = hour ? (Number(hour[1]) % 12) + (/pm/i.test(hour[2] ?? '') ? 12 : 0) : null;
  const state = (f: (typeof rows)[number]) => f.booked.length ? 'busy' : hr != null ? (f.free.includes(hr) ? 'free' : f.busy.includes(hr) ? 'busy' : '')
    : f.free.length ? 'free' : f.busy.length ? 'busy' : '';
  const sorted = [...rows].sort((a, b) => (state(a) === 'free' ? 0 : state(a) === '' ? 1 : 2) - (state(b) === 'free' ? 0 : state(b) === '' ? 1 : 2) || a.name.localeCompare(b.name));
  return new Promise((resolve) => {
    let out: string | null | undefined;
    const dlg = h('dialog', { class: 'sheet ask', 'aria-label': `Assign ${g.client}` }) as HTMLDialogElement;
    const choose = (v: string | null) => { out = v; dlg.close(); };
    const list = sorted.length ? h('div', { class: 'gt-pick' }, ...sorted.map((f) => {
      const st = state(f);
      const b = h('button', { type: 'button', class: 'gt-person' + (g.person_id === f.person_id ? ' on' : '') },
        h('span', { class: 'gt-sw', 'aria-hidden': 'true' }), h('b', {}, f.name),
        st ? h('span', { class: 'chip ' + (st === 'free' ? 'ok' : 'wn') }, st === 'free' ? 'free' : f.booked.length ? 'busy · ' + f.booked[0] : 'busy') : null) as HTMLButtonElement;
      tint(b, f.color);
      b.onclick = () => choose(f.person_id);
      return b;
    })) : h('p', { class: 'empty' }, g.day ? 'Nobody on the team yet.' : 'Give it a date first (Edit).');
    dlg.append(h('div', { class: 'sheet-body' }, h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, `Who takes ${g.client}?`),
      h('p', { class: 'meta muted' }, 'It stays unconfirmed until you tap Confirm.'), list,
      h('div', { class: 'stack mt10' },
        g.person_id ? h('button', { type: 'button', class: 'btn', onclick: (() => choose(null)) as EventListener }, 'Unassign') : null,
        h('button', { type: 'button', class: 'btn', onclick: (() => dlg.close()) as EventListener }, 'Cancel'))));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(out); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** Edit sheet: date, time, place, type. */
function editSheet(g: Grey, done: () => void): void {
  const date = h('input', { type: 'date', 'aria-label': 'Date' }) as HTMLInputElement; date.value = g.day ?? '';
  const time = h('input', { type: 'text', maxlength: '20', placeholder: '6 PM', 'aria-label': 'Time' }) as HTMLInputElement; time.value = g.start_time ?? '';
  const place = h('input', { type: 'text', maxlength: '300', placeholder: 'Address or venue', 'aria-label': 'Place' }) as HTMLInputElement; place.value = g.place ?? '';
  const kind = h('input', { type: 'text', maxlength: '60', placeholder: 'Photo, Video…', 'aria-label': 'Type' }) as HTMLInputElement; kind.value = g.kind ?? '';
  const save = h('button', { type: 'button', class: 'btn primary big' }, 'Save') as HTMLButtonElement;
  const dlg = h('dialog', { class: 'sheet ask', 'aria-label': `Edit ${g.client}` }, h('div', { class: 'sheet-body' },
    h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, `Edit ${g.client}`),
    h('label', { class: 'fld' }, 'Date', date), h('label', { class: 'fld' }, 'Time', time), h('label', { class: 'fld' }, 'Place', place), h('label', { class: 'fld' }, 'Type', kind),
    h('div', { class: 'stack mt10' }, save, h('button', { type: 'button', class: 'btn', onclick: (() => dlg.close()) as EventListener }, 'Cancel')))) as HTMLDialogElement;
  save.onclick = async () => {
    save.disabled = true;
    const err = await editGrey(g.id, { day: date.value || null, start: time.value.trim() || null, place: place.value.trim() || null, kind: kind.value.trim() || null });
    save.disabled = false;
    if (err) { toast(err); return; }
    dlg.close(); toast('Saved.'); done();
  };
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

/** One grey ticket card. */
export function greyCard(ctx: Ctx, g: Grey, reload: () => void, today: string): HTMLElement {
  const owner = ctx.me.role === 'owner';
  const said = g.quote ? `${g.who ? g.who + ': ' : ''}“${g.quote}”` : null;
  const card = h('article', { class: 'gt' + (g.person ? '' : ' grey'), id: 'gt-' + g.id },
    h('div', { class: 'gt-h' }, h('span', { class: 'gt-lbl' }, 'From texts · not confirmed'), h('span', { class: 'gt-app' }, g.app)),
    h('b', { class: 'gt-t' }, g.client),
    h('span', { class: 'meta' }, [g.day ? dayLabel(g.day, today) : 'No date', g.start_time ?? 'Time TBD', g.place, g.kind].filter(Boolean).join(' · ')),
    said ? h('span', { class: 'gt-said' }, said) : null,
    h('div', { class: 'gt-chips' },
      g.person ? h('span', { class: 'chip gt-who' }, first(g.person.name)) : h('span', { class: 'chip' }, 'Unassigned'),
      g.clash ? h('span', { class: 'chip dg' }, g.clash) : null,
      g.no_crew ? h('span', { class: 'chip wn' }, 'Nobody free then') : null,
      g.confidence === 'CONFIRMED' ? h('span', { class: 'chip ok' }, 'Said yes') : null));
  tint(card, g.person?.color);
  if (!owner) return card;
  const confirm = h('button', { type: 'button', class: 'btn small primary' }, 'Confirm') as HTMLButtonElement;
  confirm.onclick = () => {
    confirm.disabled = true;
    void import('./salesdesk').then((m) => m.finalizeProposal({ id: g.id, day: g.day, start: g.start_time, place: g.place, kind: g.kind, source: g.source,
      client: g.client, lead_id: g.lead_id, crew: g.person?.name ?? null }, reload)).finally(() => { confirm.disabled = false; });
  };
  const edit = h('button', { type: 'button', class: 'btn small', onclick: (() => editSheet(g, reload)) as EventListener }, 'Edit');
  const not = h('button', { type: 'button', class: 'btn small' }, 'Not a shoot') as HTMLButtonElement;
  not.onclick = () => undoable(`Not a shoot: ${g.client}.`, {
    apply: () => { card.hidden = true; }, revert: () => { card.hidden = false; },
    commit: () => decideProposal(g.id, 'not_shoot'), after: (e) => { if (!e) reload(); },
  });
  const who = h('button', { type: 'button', class: 'btn small', 'aria-haspopup': 'dialog' }, g.person ? `${first(g.person.name)} ▾` : 'Assign ▾') as HTMLButtonElement;
  who.onclick = async () => {
    const v = await pickPerson(g);
    if (v === undefined || v === g.person_id) return;
    const err = await assignGrey(g.id, v);
    if (err) { toast(err); return; }
    toast(v ? 'Assigned. Still unconfirmed.' : 'Unassigned.');
    reload();
  };
  card.append(h('div', { class: 'gt-acts' }, confirm, who, edit, not));
  return card;
}

/** One-tap assign with Undo (the existing assign path). */
function assignNow(c: NeedsCrew, person: { id: string; name: string }, btn: HTMLButtonElement, reload: () => void, ask?: CrewAsk): void {
  btn.disabled = true;
  let clash: string | null = null;
  undoable(`${first(person.name)} on ${c.title}.`, {
    apply: () => {}, revert: () => { btn.disabled = false; },
    commit: async () => {
      const [err, cl] = await ownerAssign(c.ticket_id, person.id);
      clash = cl;
      if (!err && ask) await reportSet(ask.id, 'done');
      return err;
    },
    after: (e) => { if (!e) { if (clash) toast(`Assigned. Clash: ${clash}.`); reload(); } },
  });
}

/** The Needs crew row under a shoot. */
/** assign: add Assign ▾ (off when the shoot row above already has one). */
export function needsCrewRow(ctx: Ctx, c: NeedsCrew, reload: () => void, assign = true): HTMLElement {
  const team = c.suggest;
  const row = h('div', { class: 'nc', id: 'nc-' + c.shoot_id }, h('span', { class: 'nc-lbl' }, 'Needs crew'));
  const btns = h('div', { class: 'nc-btns' });
  for (const p of c.suggest) {
    const b = h('button', { type: 'button', class: 'btn small nc-p' }, h('span', { class: 'gt-sw', 'aria-hidden': 'true' }), first(p.name), h('span', { class: 'nc-free' }, ' free')) as HTMLButtonElement;
    tint(b, p.color);
    b.onclick = () => assignNow(c, p, b, reload);
    btns.append(b);
  }
  // An agent asked who should take it: its options that name someone become one-tap buttons.
  for (const a of c.asks) {
    const opts = a.options.map(optLabel).filter(Boolean);
    btns.append(h('span', { class: 'nc-ask' }, `${a.agent}: ${a.title}`));
    for (const o of opts) {
      const person = team.find((t) => t.name.toLowerCase() === o.toLowerCase() || first(t.name).toLowerCase() === first(o).toLowerCase());
      const b = h('button', { type: 'button', class: 'btn small' }, o) as HTMLButtonElement;
      b.onclick = () => {
        if (person) { assignNow(c, person, b, reload, a); return; }
        void ask(`Answer ${a.agent}: ${o}?`, 'Send').then(async (yes) => { if (yes) { await reportSet(a.id, 'done'); toast(`Told ${a.agent}: ${o}`); reload(); } });
      };
      btns.append(b);
    }
  }
  const am = assign ? assignControl(ctx, { ticket: c.ticket_id, title: c.title, holder: null }) : null;
  if (am) btns.append(am);
  if (!c.suggest.length && !c.asks.length) row.append(h('span', { class: 'meta' }, 'Nobody marked free that day.'));
  row.append(btns);
  return row;
}
