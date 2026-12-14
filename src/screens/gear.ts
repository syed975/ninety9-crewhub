// Gear (0028): check-out / check-in and who has what.
//   Yours            what you have, due back, Return with a condition note
//   Who has what     everything checked out, overdue highlighted (owner/partner can check it in)
//   Available        Check out for a shoot you're on (crew), or for anyone (owner/partner)
//   Recently back    the last returns and their condition notes
// Owner and partner add and remove items. Zuhayr gets a notification once a day for each
// overdue item (5-minute sync, gear_overdue_alerts). No money here.
//
// gearSection() is the short read-only list that Shoots and Crew hub show.
import '../styles/gear.css';
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import type { Person } from '../lib/auth';
import { listPeople } from '../lib/admin';
import { addGear, removeGear, updateGear } from '../lib/crew';
import { checkIn, checkOut, gearDesk, gearShoots, recentReturns, type GearItem, type GearShoot } from '../lib/gear';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { needsYou, plural } from './needs';

function localDay(plus = 0): string {
  const d = new Date(); d.setDate(d.getDate() + plus);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function gearScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me } = ctx;
  const lead = me.role === 'owner' || me.role === 'partner';
  const [items, shoots, back, people] = await Promise.all([
    gearDesk(), gearShoots(), recentReturns(), lead ? listPeople() : Promise.resolve([]),
  ]);
  if (!items) {
    return h('div', { class: 'section' }, h('p', { class: 'empty' }, "Gear didn't load."),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
  }
  const act = async (fn: () => Promise<string | null>, ok: string) => ctx.refresh((await fn()) ?? ok);
  const mine = items.filter((g) => g.holder_id === me.id);
  const out = items.filter((g) => g.holder_id && g.holder_id !== me.id);
  const free = items.filter((g) => !g.holder_id);
  const overdue = items.filter((g) => g.overdue);

  const dueChip = (g: GearItem) => g.due_back
    ? h('span', { class: g.overdue ? 'chip late' : 'chip' }, (g.overdue ? 'Overdue · was due ' : 'Back by ') + shortDate(g.due_back))
    : h('span', { class: 'chip' }, 'No due date');
  const shootLine = (g: GearItem) => g.shoot_title
    ? h('div', { class: 'meta muted' }, `For ${g.shoot_title}${g.shoot_day ? ' · ' + shortDate(g.shoot_day) : ''}`) : null;

  // Return form: condition note + button. Legacy holders (no checkout row) just get cleared.
  const returnForm = (g: GearItem, label: string) => {
    if (!g.checkout_id) {
      return lead ? h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => updateGear(g.id, { holder_id: null }), `${g.name} is back.`)) as EventListener }, 'Mark back') : null;
    }
    const cond = h('input', { placeholder: 'Condition (optional), e.g. scratch on the hood', 'aria-label': 'Condition of ' + g.name }) as HTMLInputElement;
    return h('details', { class: 'gx-act' }, h('summary', { class: 'btn small' }, label),
      h('div', { class: 'stack mt8' }, cond,
        h('button', { type: 'button', class: 'btn primary', onclick: (() => act(() => checkIn(g.checkout_id!, cond.value), `${g.name} returned.`)) as EventListener }, 'Check in')));
  };

  // Check-out form. Crew: their shoots only. Owner/partner: anyone, shoot optional.
  const shootOpts = (sel: string) => [
    ...(lead ? [h('option', { value: '' }, 'No shoot')] : []),
    ...shoots.map((s: GearShoot) => { const o = h('option', { value: s.id }, `${s.day ? shortDate(s.day) + ' · ' : ''}${s.title}`) as HTMLOptionElement; o.selected = s.id === sel; return o; }),
  ];
  const outForm = (g: GearItem) => {
    if (!lead && !shoots.length) return null;
    const shoot = h('select', { 'aria-label': 'Shoot for ' + g.name }, ...shootOpts(lead ? '' : shoots[0]?.id ?? '')) as HTMLSelectElement;
    // Due back defaults to the day after the picked shoot (or tomorrow).
    const dueFor = (id: string) => { const d = shoots.find((x) => x.id === id)?.day; return d && nextDay(d) > localDay() ? nextDay(d) : localDay(1); };
    const due = h('input', { type: 'date', min: localDay(), max: localDay(60), value: dueFor(shoot.value), 'aria-label': 'Due back' }) as HTMLInputElement;
    const who = lead ? h('select', { 'aria-label': 'Who takes ' + g.name },
      ...people.filter((p) => p.active).map((p) => { const o = h('option', { value: p.id }, p.name) as HTMLOptionElement; o.selected = p.id === me.id; return o; })) as HTMLSelectElement : null;
    shoot.addEventListener('change', () => { due.value = dueFor(shoot.value); });
    return h('details', { class: 'gx-act' }, h('summary', { class: 'btn small' }, 'Check out'),
      h('div', { class: 'stack mt8' },
        who ? h('label', {}, 'Who', who) : null,
        h('label', {}, 'Shoot', shoot),
        h('label', {}, 'Due back', due),
        h('button', { type: 'button', class: 'btn primary', onclick: (() => {
          if (!lead && !shoot.value) return ctx.refresh('Pick a shoot you are on.');
          void act(() => checkOut(g.id, due.value, shoot.value || null, who ? who.value : null), `${g.name} checked out.`);
        }) as EventListener }, 'Check out')));
  };

  const line = (g: GearItem, kind: 'mine' | 'out' | 'free') => h('div', { class: 'job gx-item' + (g.overdue ? ' late' : '') },
    h('div', { class: 'row-line' }, h('b', {}, g.name),
      kind === 'free' ? h('span', { class: 'chip on' }, 'Available') : kind === 'out' ? h('span', { class: 'chip' }, g.holder ?? 'Someone') : dueChip(g)),
    kind === 'out' ? h('div', { class: 'eb-tags gx-tags' }, dueChip(g)) : null,
    kind !== 'free' ? shootLine(g) : null,
    g.note ? h('div', { class: 'meta muted' }, g.note) : null,
    kind === 'free' && g.last_condition ? h('div', { class: 'meta muted' }, `Last back ${g.last_back_at ? shortDate(g.last_back_at) : ''}: ${g.last_condition}`) : null,
    h('div', { class: 'actions mt8' },
      kind === 'mine' ? returnForm(g, 'Return') : null,
      kind === 'out' && lead ? returnForm(g, 'Check in') : null,
      kind === 'free' ? outForm(g) : null,
      kind === 'free' && lead ? h('button', { type: 'button', class: 'btn small ghost', onclick: (async () => {
        if (await ask(`Remove ${g.name} from the list?`, 'Remove')) void act(() => removeGear(g.id), 'Removed.');
      }) as EventListener }, 'Remove') : null));

  const add = lead ? (() => {
    const input = h('input', { placeholder: 'New item, e.g. Sony A7 IV body', 'aria-label': 'New gear item', maxlength: '80' }) as HTMLInputElement;
    return h('div', { class: 'actions mt8' }, input, h('button', { type: 'button', class: 'btn small', onclick: (() => {
      if (input.value.trim()) void act(() => addGear(input.value), 'Added.');
    }) as EventListener }, 'Add'));
  })() : null;

  return h('div', { class: 'gx' },
    lead ? needsYou([{ n: overdue.length, text: `${plural(overdue.length, 'item')} overdue`, go: () => ctx.go('gear', 'out') }]) : null,
    h('section', { class: 'section', id: 'sec-mine' }, h('h3', {}, 'You have'),
      mine.length ? h('div', { class: 'list' }, ...mine.map((g) => line(g, 'mine'))) : h('p', { class: 'empty' }, 'Nothing checked out to you.')),
    h('div', { class: 'gx-cols' },
      h('section', { class: 'section', id: 'sec-out' }, h('h3', {}, 'Who has what', h('em', {}, String(out.length))),
        out.length ? h('div', { class: 'list' }, ...out.map((g) => line(g, 'out'))) : h('p', { class: 'empty' }, 'Everything else is in the studio.')),
      h('section', { class: 'section', id: 'sec-free' }, h('h3', {}, 'Available', h('em', {}, String(free.length))),
        !lead && !shoots.length && free.length ? h('p', { class: 'meta muted' }, "You can check gear out for a shoot you're on.") : null,
        free.length ? h('div', { class: 'list' }, ...free.map((g) => line(g, 'free'))) : h('p', { class: 'empty' }, items.length ? 'Nothing free right now.' : 'No gear listed yet.'),
        add)),
    back.length ? h('section', { class: 'section' }, h('h3', {}, 'Recently back'),
      h('div', { class: 'list' }, ...back.map((r) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, r.gear?.name ?? 'Item'), r.condition_note ? h('div', { class: 'meta' }, r.condition_note) : null),
        h('span', { class: 'meta' }, [r.people?.name?.split(' ')[0], shortDate(r.back_at)].filter(Boolean).join(' · ')))))) : null);
}

function nextDay(d: string): string {
  const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + 1);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

/** Short read-only "who has what" for Shoots and Crew hub. Check-out lives on the Gear tab. */
export async function gearSection(me: Person, _refresh: (msg?: string) => void): Promise<HTMLElement> {
  const items = (await gearDesk()) ?? [];
  const out = items.filter((g) => g.holder_id);
  return h('div', { class: 'section' }, h('h3', {}, 'Gear out'),
    out.length ? h('div', { class: 'list' }, ...out.map((g) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, g.name), g.due_back ? h('div', { class: g.overdue ? 'meta warn' : 'meta' }, (g.overdue ? 'Overdue, was due ' : 'Back by ') + shortDate(g.due_back)) : null),
      h('span', { class: g.holder_id === me.id ? 'chip on' : 'meta' }, g.holder_id === me.id ? 'You' : g.holder ?? 'Someone'))))
      : h('p', { class: 'empty' }, items.length ? 'All gear is in the studio.' : 'No gear listed.'),
    h('p', { class: 'meta muted' }, 'Check gear out and back in under Me, then Gear.'));
}
