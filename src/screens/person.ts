// Team page, read only: what one crew member sees on their own tabs (shoots, availability,
// edits, hours, requests, info), opened by Zuhayr or Huzaifa from a roster ("view as").
//
// The database decides what loads (RLS, 0005/0009): the owner gets everything; the partner
// gets crew pages but not Zuhayr's, and pay status only with settings.partner_money on;
// crew get nothing for anyone but themselves. The checks below just explain empty pages.
import { h } from '../lib/dom';
import { listTickets, myAvailability, myEdits, myHours, myNeeds, myProfile, today } from '../lib/data';
import { payLines, rateOn, rates, type PayLine } from '../lib/admin';
import { personRow, rsvpsFor } from '../lib/hub';
import type { Ctx } from '../modules/types';
import { money, shortDate } from './fmt';
import { when } from './tickets';

const HOURS = Array.from({ length: 15 }, (_, i) => i + 8); // 8 AM..10 PM, same grid as Availability
const label = (x: number) => (x % 12 || 12) + (x < 12 ? 'a' : 'p');

export async function personScreen(ctx: Ctx, personId: string): Promise<HTMLElement> {
  const { me } = ctx;
  const back = h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.go(sessionStorage.getItem('crewhub-tab') || 'hub')) as EventListener }, 'Back');
  const p = await personRow(personId);
  // Crew can only open their own page; partner never opens Zuhayr's.
  if (!p || me.role === 'crew' || (me.role === 'partner' && p.role === 'owner')) {
    return h('div', {}, back, h('p', { class: 'empty mt10' }, 'You can only open your own page.'));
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
      h('th', { class: 'tl' }, new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' })),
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
    h('p', { class: 'muted' }, `Viewing ${p.name.split(' ')[0]}'s page. Read only.`),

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
        h('span', { class: 'chip' }, e.status))))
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
