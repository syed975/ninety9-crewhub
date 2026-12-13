// Team page. Everyone signed in gets the public card (team_cards(), 0023): avatar, role note,
// level, skills, gear they own, portfolio / Instagram and their confirmed shoots. Your own card
// has the edit forms for your links and gear. Zuhayr and Huzaifa also get Text / Call and the
// read-only "view as" page below it: what that crew member sees on their own tabs (shoots,
// availability, edits, hours, requests, info).
//
// The database decides what loads (RLS, 0005/0009/0023): the owner gets everything; the partner
// gets crew pages but not Zuhayr's, and pay status only with settings.partner_money on;
// crew get the public card for anyone else, never phone, email or pay.
import { dot, h } from '../lib/dom';
import { listTickets, myAvailability, myEdits, myHours, myNeeds, myProfile, today } from '../lib/data';
import { payLines, rateOn, rates, updatePerson, type PayLine } from '../lib/admin';
import { ROLES } from './setup';
import { personRow, rsvpsFor } from '../lib/hub';
import { addGear, gearOf, personShoots, removeGear, saveCardLinks, teamCard, type Card } from '../lib/team';
import type { Ctx } from '../modules/types';
import { money, shortDate } from './fmt';
import { avatar, roleName } from './team';
import { when } from './tickets';
import '../styles/team.css';
import { editStatus } from '../lib/status';
import { dayLong } from '../lib/when';

const HOURS = Array.from({ length: 15 }, (_, i) => i + 8); // 8 AM..10 PM, same grid as Availability
const label = (x: number) => (x % 12 || 12) + (x < 12 ? 'a' : 'p');

export async function personScreen(ctx: Ctx, personId: string): Promise<HTMLElement> {
  const { me } = ctx;
  const back = h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.back()) as EventListener }, 'Back');
  const card = await teamCard(personId);
  if (!card) return h('div', {}, back, h('p', { class: 'empty mt10' }, 'This person isn\'t on the team anymore.'));
  // Full page: Zuhayr for anyone; Huzaifa for anyone but Zuhayr. Everyone else: the public card.
  const full = me.role === 'owner' || (me.role === 'partner' && card.role !== 'owner');
  const p = full ? await personRow(personId) : null;
  if (!full || !p) {
    return h('div', {}, h('div', { class: 'row-line' }, h('h2', {}, card.name), back), await cardView(ctx, card, null, true));
  }
  const money_ok = me.role === 'owner' || ctx.partnerMoney;
  const from = today().slice(0, 8) + '01';
  const [profile, tickets, avail, edits, hours, needs, pay, allRates] = await Promise.all([
    myProfile(p.id), listTickets(), myAvailability(p.id, today()), myEdits(p.id), myHours(p.id, from), myNeeds(p.id),
    money_ok ? payLines(from) : Promise.resolve([] as PayLine[]),
    money_ok ? rates() : Promise.resolve([]),
  ]);
  const shoots = tickets.filter((t) => t.person_id === p.id && t.part === 'shoot' && t.status !== 'done' && (!t.day || t.day >= today()));
  const answers = await rsvpsFor([...new Set(shoots.map((t) => t.shoot_id).filter((x): x is string => !!x))]);
  const row = (k: string, v: string | null | undefined) => (v ? h('div', { class: 'row' }, h('span', { class: 'meta' }, k), h('span', {}, v)) : null);

  // Availability, next 14 days, read only.
  const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(today() + 'T12:00:00'); d.setDate(d.getDate() + i); return d.toISOString().slice(0, 10); });
  const grid = h('table', {},
    h('tr', {}, h('th', {}), ...HOURS.map((x) => h('th', {}, label(x)))),
    ...days.map((d) => h('tr', {},
      h('th', { class: 'tl' }, dayLong(d)),
      ...HOURS.map((x) => h('td', {}, h('span', { class: 'slot ' + (avail[d]?.[String(x)] ?? '') }))))));

  // Hours this month; pay status and dollars only when money is allowed for the viewer.
  const payOf = (id: string) => pay.find((l) => l.id === id);
  const total = hours.reduce((s, r) => s + Number(r.hours), 0);
  const owed = money_ok ? hours.reduce((s, r) => {
    const l = payOf(r.id);
    return s + Number(r.hours) * (l?.rate_at_time ?? rateOn(allRates, p.id, r.date) ?? 0);
  }, 0) : 0;

  return h('div', {},
    h('div', { class: 'row-line' }, h('h2', {}, p.name), back),
    await cardView(ctx, card, profile?.phone ?? p.phone, false),
    me.role === 'owner' ? skillsEditor(ctx, p.id, p.name, card.skills) : null,
    me.role === 'owner' ? colorEditor(ctx, p.id, p.name, card.color) : null,
    h('p', { class: 'muted' }, `Below: ${p.name}'s own tabs. Read only.`),

    h('div', { class: 'section' }, h('h3', {}, 'Info'),
      h('div', { class: 'list' },
        row('Role', p.role), row('Email', p.email), row('Phone', profile?.phone ?? p.phone), row('What they do', profile?.roles?.join(', ')),
        row('Slack', profile?.slack_handle), row('Emergency contact', profile?.ec_name ? `${profile.ec_name} · ${profile.ec_phone ?? ''}` : null),
        row('Last seen', p.last_seen_at ? shortDate(p.last_seen_at) : 'Not signed in yet'), row('Setup', p.setup_done ? 'Done' : 'Not done'))),

    h('div', { class: 'section' }, h('h3', {}, 'Shoots'),
      shoots.length ? h('div', { class: 'list' }, ...shoots.map((t) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, t.title), h('div', { class: 'meta' }, when(t) + (t.place ? ' · ' + t.place : ''))),
        h('span', { class: 'chip' }, 'RSVP: ' + (answers.find((a) => a.shoot_id === t.shoot_id && a.person_id === p.id)?.answer ?? 'none')))))
        : h('p', { class: 'empty' }, 'No upcoming shoots.')),

    h('div', { class: 'section' }, h('h3', {}, 'Availability'), h('div', { class: 'avail' }, grid)),

    h('div', { class: 'section' }, h('h3', {}, 'Edits'),
      edits.length ? h('div', { class: 'list' }, ...edits.map((e) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, e.project), h('div', { class: 'meta' }, [e.client_name, e.due ? 'Due ' + shortDate(e.due) : null].filter(Boolean).join(' · '))),
        h('span', { class: 'chip' }, editStatus(e.status)))))
        : h('p', { class: 'empty' }, 'No edits.')),

    h('div', { class: 'section' }, h('h3', {}, 'Hours this month'),
      h('p', { class: 'muted' }, `${total}h logged` + (money_ok ? ` · ${money(owed)} estimated` : '')),
      hours.length ? h('div', { class: 'list' }, ...hours.map((r) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, `${shortDate(r.date)} · ${Number(r.hours)}h`, r.note ? h('div', { class: 'meta' }, r.note) : null),
        money_ok ? h('span', { class: 'chip' }, payOf(r.id)?.status ?? 'pending') : null)))
        : h('p', { class: 'empty' }, 'No hours this month.')),

    h('div', { class: 'section' }, h('h3', {}, 'Requests'),
      needs.length ? h('div', { class: 'list' }, ...needs.map((n) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, n.kind), ' ', n.body, n.reply ? h('div', { class: 'meta' }, 'Reply: ' + n.reply) : null),
        h('span', { class: n.status === 'done' ? 'chip' : 'chip on' }, n.status === 'done' ? 'Done' : 'Open'))))
        : h('p', { class: 'empty' }, 'No requests.')),
  );
}

// The public card: what any teammate sees. phone is passed only for Zuhayr / Huzaifa, who also
// get the RSVP shoot list on the full page, so withShoots is off for them.
async function cardView(ctx: Ctx, c: Card, phone: string | null, withShoots: boolean): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  const self = c.id === me.id;
  const canEditGear = self || me.role === 'owner';
  const [gear, shoots] = await Promise.all([canEditGear ? gearOf(c.id) : Promise.resolve([]), withShoots ? personShoots(c.id) : Promise.resolve([])]);
  const tel = (phone ?? '').replace(/[^\d+]/g, '');
  const act = async (fn: () => Promise<string | null>, ok: string) => refresh((await fn()) ?? ok);

  const links = [
    c.portfolio_url ? h('a', { class: 'btn small', href: c.portfolio_url, target: '_blank', rel: 'noopener noreferrer' }, 'Portfolio') : null,
    c.instagram ? h('a', { class: 'btn small', href: 'https://instagram.com/' + encodeURIComponent(c.instagram), target: '_blank', rel: 'noopener noreferrer' }, '@' + c.instagram) : null,
    tel ? h('a', { class: 'btn small', href: 'sms:' + tel }, 'Text') : null,
    tel ? h('a', { class: 'btn small', href: 'tel:' + tel }, 'Call') : null,
  ].filter(Boolean) as HTMLElement[];

  // Gear: names for planning (no money). Your own list, and Zuhayr's view, can be edited.
  const gearList = canEditGear
    ? (gear.length ? h('div', { class: 'list' }, ...gear.map((g) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, g.item), g.note ? h('div', { class: 'meta' }, g.note) : null),
      h('button', { type: 'button', class: 'btn small', 'aria-label': 'Remove ' + g.item, onclick: (() => act(() => removeGear(g.id), 'Removed.')) as EventListener }, 'Remove'))))
      : h('p', { class: 'empty' }, self ? 'Add the gear you own so Zuhayr can plan shoots.' : 'No gear listed.'))
    : (c.gear.length ? h('div', { class: 'chips' }, ...c.gear.map((g) => h('span', { class: 'chip' }, g))) : h('p', { class: 'empty' }, 'No gear listed.'));
  let gearForm: HTMLElement | null = null;
  if (canEditGear) {
    const item = h('input', { placeholder: 'Item, e.g. Sony A7 IV', 'aria-label': 'Gear item', maxlength: '80' }) as HTMLInputElement;
    const note = h('input', { placeholder: 'Note (optional)', 'aria-label': 'Gear note', maxlength: '200' }) as HTMLInputElement;
    gearForm = h('div', { class: 'stack mt8' }, item, note,
      h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => addGear(c.id, item.value, note.value), 'Gear added.')) as EventListener }, 'Add gear'));
  }

  // Your own links: photo, portfolio, Instagram.
  let edit: HTMLElement | null = null;
  if (self) {
    const photo = h('input', { type: 'url', placeholder: 'https://...', 'aria-label': 'Photo link', value: c.photo_url ?? '' }) as HTMLInputElement;
    const port = h('input', { type: 'url', placeholder: 'https://...', 'aria-label': 'Portfolio link', value: c.portfolio_url ?? '' }) as HTMLInputElement;
    const ig = h('input', { placeholder: 'handle', 'aria-label': 'Instagram handle', value: c.instagram ?? '', autocapitalize: 'off', autocomplete: 'off' }) as HTMLInputElement;
    const msg = h('p', { class: 'msg', role: 'status' });
    edit = h('details', { class: 'fold mt8' }, h('summary', {}, 'Edit my card'),
      h('div', { class: 'stack mt8' },
        h('label', {}, 'Photo link'), photo,
        h('label', {}, 'Portfolio link'), port,
        h('label', {}, 'Instagram'), ig,
        h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
          const err = await saveCardLinks(me.id, { photo_url: photo.value, portfolio_url: port.value, instagram: ig.value });
          if (err) { msg.textContent = err; msg.classList.add('err'); } else refresh('Card saved.');
        }) as EventListener }, 'Save'),
        msg));
  }

  return h('div', { class: 'section pcard' },
    h('div', { class: 'pcard-top' }, avatar(c, 'lg'),
      h('div', { class: 'grow' },
        h('div', { class: 'meta muted' }, [roleName(c.role), c.level].filter(Boolean).join(' · ')),
        c.role_note ? h('p', { class: 'pcard-note' }, c.role_note) : null)),
    c.skills.length ? h('div', { class: 'chips mt8' }, ...c.skills.map((s) => h('span', { class: 'chip on' }, s))) : null,
    links.length ? h('div', { class: 'actions mt10' }, ...links) : null,
    edit,
    h('h3', {}, 'Gear'), gearList, gearForm,
    withShoots ? h('h3', {}, 'Confirmed shoots, next 30 days') : null,
    !withShoots ? null : shoots.length ? h('div', { class: 'list' }, ...shoots.map((s) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, s.title),
        h('div', { class: 'meta' }, [when({ day: s.day, due: null, start_time: s.start_time, end_time: s.end_time }), s.place, s.client].filter(Boolean).join(' · '))))))
      : h('p', { class: 'empty' }, 'No confirmed shoots coming up.'));
}

/** Zuhayr sets someone's skills (people.skills; open jobs match on them). Home → "Set <name>'s
 *  skills" lands here (0049). Toggle buttons, then Save. */
function skillsEditor(ctx: Ctx, pid: string, name: string, current: string[]): HTMLElement {
  const on = new Set(current);
  const msg = h('p', { class: 'field-err', role: 'alert', hidden: true });
  const chip = (s: string) => {
    const b = h('button', { type: 'button', class: 'chip tap' + (on.has(s) ? ' on' : ''), 'aria-pressed': String(on.has(s)) }, s) as HTMLButtonElement;
    b.onclick = () => { on.has(s) ? on.delete(s) : on.add(s); b.classList.toggle('on', on.has(s)); b.setAttribute('aria-pressed', String(on.has(s))); };
    return b;
  };
  const save = h('button', { type: 'button', class: 'btn primary small', onclick: (async (e: Event) => {
    const b = e.currentTarget as HTMLButtonElement;
    if (!on.size) { msg.textContent = 'Pick at least one.'; msg.hidden = false; return; }
    b.disabled = true; msg.hidden = true;
    const err = await updatePerson(pid, { skills: ROLES.filter((r) => on.has(r)) });
    if (err) { b.disabled = false; msg.textContent = err; msg.hidden = false; return; }
    ctx.refresh(`${name.split(' ')[0]}'s skills saved.`);
  }) as EventListener }, 'Save skills');
  return h('div', { class: 'section', id: 'sec-skills' }, h('h3', {}, 'Skills'),
    h('div', { class: 'chips mt8' }, ...ROLES.map(chip)), msg, h('div', { class: 'mt8' }, save));
}

// Each person's color (people.color, 0065): their tickets on Schedule (grey ones once assigned) and
// their dots use it. Zuhayr picks from the Slate person palette.
const PALETTE = ['#FF6B5B', '#4FC3F7', '#7CE38B', '#FFB547', '#B46CFF', '#2EE6A6', '#FF8AD8', '#8AB4FF', '#F3D35B', '#5BD1C7'];
function colorEditor(ctx: Ctx, pid: string, name: string, current: string | null): HTMLElement {
  const sw = (c: string) => {
    const on = (current ?? '').toLowerCase() === c.toLowerCase();
    const b = h('button', { type: 'button', class: 'chip tap color-sw' + (on ? ' on' : ''), 'aria-pressed': String(on), 'aria-label': `Color ${c}` }, dot(c)) as HTMLButtonElement;
    b.onclick = async () => {
      b.disabled = true;
      const err = await updatePerson(pid, { color: c });
      if (err) { b.disabled = false; ctx.refresh(err); return; }
      ctx.refresh(`${name.split(' ')[0]}'s color saved.`);
    };
    return b;
  };
  return h('div', { class: 'section', id: 'sec-color' }, h('h3', {}, 'Color'),
    h('p', { class: 'meta muted' }, 'Their tickets and dots on Schedule use it.'), h('div', { class: 'chips mt8' }, ...PALETTE.map(sw)));
}
