// Grey tickets and Needs crew on the owner's Schedule (0065).
//   Grey ticket  a booking proposal on its date: "From texts · not confirmed", the app it came from,
//                who, time, place, type and the quoted line, a clash chip. Unassigned = grey; once
//                assigned it takes that person's color but keeps the dashed edge until confirmed.
//                Confirm (the Finalize sheet → real shoot + tickets; the assignee stays on), Edit
//                (date / time / place / type), Not a shoot (Undo 5 s), Assign ▾ (anyone, free first).
//   Needs crew   a shoot with an open shoot part: suggested people as one-tap buttons (Undo 5 s) and
//                Assign ▾ for anyone else; an agent's crew question for that shoot shows here too.
// F55 (0067): every grey ticket has a type (shoot, edit, retainer, meeting) and a source line
//   (texts, a drop, a won deal). Confirm: shoot / edit → Finalize (unchanged); retainer → the
//   retainer sheet (recurring rule, "Retainer set: every …"); meeting → the meeting sheet (owner-only
//   Schedule entry, reminder 1 h before). Meetings and planned retainer cycles have their own cards.
import '../styles/schedgrey.css';
import '../styles/flow.css';
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { toast, undoable } from '../lib/undo';
import { decideProposal, ownerAssign } from '../lib/remote';
import { reportSet } from '../lib/feed';
import { whoIsFree } from '../lib/shoots';
import {
  assignGrey, cadenceText, cancelMeeting, confirmMeeting, confirmRetainer, editGrey, niceTime, optLabel, weekdayNames,
  type Cadence, type CrewAsk, type Grey, type Meeting, type NeedsCrew, type Planned,
} from '../lib/schedgrey';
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

const TYPE_NAME: Record<string, string> = { shoot: 'Shoot', edit: 'Edit', retainer: 'Retainer', meeting: 'Meeting' };
/** "From texts" / "From a drop" / "Won deal" … for the card's top line. */
export function fromLine(source: string): string {
  if (['WhatsApp', 'Gmail', 'Thumbtack', 'Instagram', 'Slack'].includes(source)) return 'From ' + source; // scanner sources (0068)
  return source === 'Drop' ? 'From a drop' : source === 'Deal Desk' ? 'Won deal' : source === 'Lead' ? 'From Leads' : source === 'Intake' ? 'From intake'
    : source === 'Agent' ? 'From an agent' : 'From texts';
}
const money = (n: number) => '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });

/** The type's own line: "every 2 weeks on Tuesday · 4 reels" or "with Dr. Lee · 45 min · link". */
function typeLine(g: Grey): string | null {
  if (g.type === 'retainer') return [cadenceText(g.cadence, g.weekday), g.deliverables].filter(Boolean).join(' · ');
  if (g.type === 'meeting') return [g.meet_with && g.meet_with !== g.client ? 'with ' + g.meet_with : null, g.minutes ? g.minutes + ' min' : null, g.link ? 'Online link' : null].filter(Boolean).join(' · ') || null;
  return null;
}

/** One grey ticket card. */
export function greyCard(ctx: Ctx, g: Grey, reload: () => void, today: string): HTMLElement {
  const owner = ctx.me.role === 'owner';
  const type = g.type ?? 'shoot';
  const said = g.quote ? `${g.who ? g.who + ': ' : ''}“${g.quote}”` : null;
  const tl = typeLine(g);
  // Zuhayr only (the server sends these to him alone): who won it and for how much.
  const won = owner && g.source === 'Deal Desk' ? ['Won by ' + (g.won_by ?? 'Deal Desk'), g.price != null ? money(g.price) : null].filter(Boolean).join(' · ') : null;
  const card = h('article', { class: 'gt gt-' + type + (g.person ? '' : ' grey'), id: 'gt-' + g.id },
    h('div', { class: 'gt-h' }, h('span', { class: 'gt-lbl' }, `${fromLine(g.source)} · not confirmed`), h('span', { class: 'gt-app' }, g.app)),
    h('div', { class: 'gt-tl' }, h('span', { class: 'gt-type' }, TYPE_NAME[type]), h('b', { class: 'gt-t' }, g.client)),
    h('span', { class: 'meta' }, [g.day ? (type === 'retainer' ? 'Starts ' : '') + dayLabel(g.day, today) : type === 'retainer' ? 'Start date not set' : 'No date',
      g.start_time ?? 'Time TBD', g.place, g.kind].filter(Boolean).join(' · ')),
    tl ? h('span', { class: 'meta' }, tl) : null,
    won ? h('span', { class: 'gt-won' }, won) : null,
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
    if (type === 'retainer') { retainerSheet(g, reload); return; }
    if (type === 'meeting') { meetingSheet(g, today, reload); return; }
    confirm.disabled = true;
    void import('./salesdesk').then((m) => m.finalizeProposal({ id: g.id, day: g.day, start: g.start_time, place: g.place, kind: g.kind, source: g.source,
      client: g.client, lead_id: g.lead_id, crew: g.person?.name ?? null, price: g.price ?? null, deposit: g.deposit ?? null }, reload)).finally(() => { confirm.disabled = false; });
  };
  const edit = h('button', { type: 'button', class: 'btn small', onclick: (() => editSheet(g, reload)) as EventListener }, 'Edit');
  const notLabel = type === 'meeting' ? 'Not a meeting' : type === 'retainer' ? 'Not a retainer' : 'Not a shoot';
  const not = h('button', { type: 'button', class: 'btn small' }, notLabel) as HTMLButtonElement;
  not.onclick = () => undoable(`${notLabel}: ${g.client}.`, {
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
  card.append(h('div', { class: 'gt-acts' }, confirm, type === 'meeting' ? null : who, edit, not));
  return card;
}

/** A small sheet with fields and one primary button; save returns an error line or null to close. */
function formSheet(title: string, fields: HTMLElement[], button: string, save: () => Promise<string | null>): void {
  const go = h('button', { type: 'button', class: 'btn primary big' }, button) as HTMLButtonElement;
  const msg = h('p', { class: 'meta err', role: 'alert' });
  const dlg = h('dialog', { class: 'sheet ask', 'aria-label': title }, h('div', { class: 'sheet-body' },
    h('div', { class: 'grip', 'aria-hidden': 'true' }), h('p', { class: 'ask-q' }, title), ...fields, msg,
    h('div', { class: 'stack mt10' }, go, h('button', { type: 'button', class: 'btn', onclick: (() => dlg.close()) as EventListener }, 'Cancel')))) as HTMLDialogElement;
  go.onclick = async () => {
    go.disabled = true;
    const err = await save();
    go.disabled = false;
    if (err) { msg.textContent = err; return; }
    dlg.close();
  };
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
const fld = (label: string, el: HTMLElement) => h('label', { class: 'fld' }, label, el);
/** "6 PM" / "18:00" → "18:00" for a time input, else "". */
function to24(t: string | null | undefined): string {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?/i.exec(t ?? '');
  if (!m || (!m[2] && !m[3])) return '';
  let hh = Number(m[1]) % 24;
  if (/^p/i.test(m[3] ?? '') && hh < 12) hh += 12;
  if (/^a/i.test(m[3] ?? '') && hh === 12) hh = 0;
  return `${String(hh).padStart(2, '0')}:${m[2] ?? '00'}`;
}

/** Confirm a retainer: how often, which day, time, start, hours, deliverables, monthly (Zuhayr only). */
export function retainerSheet(g: Grey, reload: () => void): void {
  const cad = h('select', { 'aria-label': 'How often' }, ...([['weekly', 'Every week'], ['biweekly', 'Every 2 weeks'], ['monthly', 'Every month']] as [Cadence, string][])
    .map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  cad.value = g.cadence ?? 'weekly';
  const startDay = h('input', { type: 'date', 'aria-label': 'First day' }) as HTMLInputElement; startDay.value = g.day ?? '';
  const wd = h('select', { 'aria-label': 'Day' }, ...weekdayNames.map((d, i) => h('option', { value: String(i + 1) }, d))) as HTMLSelectElement;
  wd.value = String(g.weekday ?? (g.day ? ((new Date(g.day + 'T12:00:00').getDay() + 6) % 7) + 1 : 1));
  const time = h('input', { type: 'time', step: '900', 'aria-label': 'Time' }) as HTMLInputElement; time.value = to24(g.start_time);
  const hours = h('input', { type: 'number', min: '0.5', max: '16', step: '0.5', inputmode: 'decimal' }) as HTMLInputElement; hours.value = '2';
  const del = h('input', { type: 'text', maxlength: '300', placeholder: '4 reels, 20 photos' }) as HTMLInputElement; del.value = g.deliverables ?? '';
  const monthly = h('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric' }) as HTMLInputElement; monthly.value = g.price != null ? String(g.price) : '';
  formSheet(`Retainer for ${g.client}`, [
    fld('How often', cad), fld('Day', wd), fld('Time', time), fld('First day', startDay), fld('Hours each time', hours),
    fld('Deliverables each time', del), fld('Monthly amount (Zuhayr only)', monthly),
    h('p', { class: 'meta muted' }, 'Each time gets its own shoot and open tickets, made ahead by Autopilot.'),
  ], 'Set retainer', async () => {
    if (hours.value && !(Number(hours.value) > 0 && Number(hours.value) <= 16)) return 'Hours are 0.5 to 16.';
    const r = await confirmRetainer(g.id, { cadence: cad.value as Cadence, weekday: Number(wd.value), start: time.value || null, startDay: startDay.value || null,
      hours: hours.value ? Number(hours.value) : null, deliverables: del.value.trim() || null, monthly: monthly.value === '' ? null : Number(monthly.value) });
    if ('error' in r) return r.error;
    toast(r.text);
    reload();
    return null;
  });
}

/** Confirm a meeting: date, time, length, place, link. No crew, no money. */
export function meetingSheet(g: Grey, today: string, reload: () => void): void {
  const date = h('input', { type: 'date', min: today, 'aria-label': 'Date' }) as HTMLInputElement; date.value = g.day && g.day >= today ? g.day : '';
  const time = h('input', { type: 'time', step: '300', 'aria-label': 'Time' }) as HTMLInputElement; time.value = to24(g.start_time);
  const len = h('input', { type: 'number', min: '5', max: '600', step: '5', inputmode: 'numeric' }) as HTMLInputElement; len.value = String(g.minutes ?? 30);
  const place = h('input', { type: 'text', maxlength: '300', placeholder: 'Office, cafe, or leave empty' }) as HTMLInputElement; place.value = g.place ?? '';
  const link = h('input', { type: 'url', maxlength: '500', placeholder: 'https://meet.google.com/…' }) as HTMLInputElement; link.value = g.link ?? '';
  formSheet(`Meeting with ${g.meet_with ?? g.client}`, [
    h('div', { class: 'sd-two' }, fld('Date', date), fld('Time', time)), fld('Minutes', len), fld('Place', place), fld('Online link', link),
    h('p', { class: 'meta muted' }, 'Only you see it. You get a reminder 1 hour before.'),
  ], 'Add meeting', async () => {
    if (!date.value) return 'Pick a date.';
    if (!time.value) return 'Pick a time.';
    const err = await confirmMeeting(g.id, { day: date.value, start: time.value, minutes: Number(len.value || 30), place: place.value.trim() || null, link: link.value.trim() || null });
    if (err) return err;
    toast(`Meeting added: ${niceTime(time.value)}. Reminder 1 hour before.`);
    reload();
    return null;
  });
}

/** Zuhayr's meeting on the Schedule: time, who, place, the link, Cancel (with Undo). */
export function meetingCard(m: Meeting, reload: () => void): HTMLElement {
  const card = h('article', { class: 'mt-card', id: 'mt-' + m.id },
    h('div', { class: 'gt-h' }, h('span', { class: 'gt-lbl' }, 'Meeting · only you'), h('span', { class: 'gt-app' }, `${m.minutes} min`)),
    h('div', { class: 'gt-tl' }, h('span', { class: 'mt-time' }, niceTime(m.start_time) ?? m.start_time), h('b', { class: 'gt-t' }, m.with ?? m.title)),
    m.place ? h('span', { class: 'meta' }, m.place) : null);
  const acts = h('div', { class: 'gt-acts' },
    m.link && /^https:\/\//.test(m.link) ? h('a', { class: 'btn small primary', href: m.link, target: '_blank', rel: 'noopener' }, 'Join') : null);
  const cancel = h('button', { type: 'button', class: 'btn small' }, 'Cancel meeting') as HTMLButtonElement;
  cancel.onclick = () => undoable(`Meeting cancelled: ${m.with ?? m.title}.`, {
    apply: () => { card.hidden = true; }, revert: () => { card.hidden = false; },
    commit: () => cancelMeeting(m.id), after: (e) => { if (!e) reload(); },
  });
  acts.append(cancel);
  card.append(acts);
  return card;
}

/** A retainer cycle ahead with no shoot yet: a light placeholder. */
export function plannedCard(p: Planned): HTMLElement {
  return h('article', { class: 'pl-card', id: `pl-${p.rule_id}-${p.day}` },
    h('span', { class: 'gt-lbl' }, p.made ? 'Retainer · being added' : 'Retainer · planned'),
    h('b', {}, p.client ?? p.title),
    h('span', { class: 'meta' }, [niceTime(p.start_time) ?? 'Time TBD', p.deliverables].filter(Boolean).join(' · ')));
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
