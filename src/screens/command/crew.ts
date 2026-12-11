// Crew: cards live from shoots (next shoot, shoots in 30 days, hours this month), the 14-day
// lanes (one row per person; tap a name to show only theirs, shared with the master calendar)
// and crew needs, which live in the Crew hub (link).
import { h } from '../../lib/dom';
import type { CcCalRow, CcCrew } from '../../lib/command-types';
import { openShoot } from '../../lib/shootlink';
import { dayLong, dayShort, plusDays, weekday } from '../../lib/when';
import { card, chips, list, none, part, section, tint, type CC, type Env } from './parts';
import { cal, calRows } from './schedule';

function crewCards(d: CC, env: Env): HTMLElement {
  return card('Crew · live from shoots', list(env, d.crew, 'No crew yet.', (rows: CcCrew[]) => h('div', { class: 'cc-crew' }, ...rows.map((c) => {
    const inner: (Node | string)[] = [
      h('span', { class: 'cc-cn' }, h('i', { class: 'cc-dot', 'aria-hidden': 'true' }), h('b', {}, c.name)),
      h('small', {}, [c.level, c.skills.join(', ')].filter(Boolean).join(' · ') || 'Crew'),
      h('small', {}, c.next_day ? `Next: ${dayLong(c.next_day)}${c.next_time ? ' ' + c.next_time : ''}` : 'No shoots booked'),
      h('small', {}, `${c.shoots_30d} shoots in 30 days · ${c.hours_month}h this month`),
    ];
    return tint(h('button', { type: 'button', class: 'cc-cc tap', onclick: (() => env.ctx.openPerson(c.person_id)) as EventListener }, ...inner), c.color);
  }))));
}

function lanes(d: CC, env: Env): HTMLElement {
  const body = list(env, d.cal, 'No shoots in the next 14 days.', (raw: CcCalRow[]) => {
    const all = calRows(raw);
    const days = Array.from({ length: 14 }, (_, i) => plusDays(env.today, i));
    const rows = all.filter((r) => r.day >= days[0] && r.day <= days[13]);
    const people = (d.crew ?? []).map((c) => ({ name: c.name, color: c.color }));
    for (const r of rows) if (!people.some((p) => p.name === r.person)) people.push({ name: r.person, color: r.color });
    const n = (p: string) => rows.filter((r) => p === 'All' || r.person === p).length;
    const grid = h('div', { class: 'cc-lanes', role: 'table', 'aria-label': 'Crew calendars, next 14 days' },
      h('div', { class: 'cc-lh', role: 'columnheader' }),
      ...days.map((dd, i) => h('div', { class: 'cc-lh' + (i === 0 ? ' today' : ''), role: 'columnheader' }, i === 0 ? 'Today' : `${weekday(dd)} ${Number(dd.slice(8))}`)),
      ...people.flatMap((p) => [
        tint(h('button', { type: 'button', class: 'cc-ln' + (cal.person !== 'All' && cal.person !== p.name ? ' dim' : ''), onclick: (() => { cal.person = cal.person === p.name ? 'All' : p.name; env.redraw(); }) as EventListener },
          h('i', { class: 'cc-dot', 'aria-hidden': 'true' }), p.name), p.color),
        ...days.map((dd, i) => h('div', { class: 'cc-lc' + (i === 0 ? ' today' : ''), role: 'cell' },
          ...rows.filter((r) => r.day === dd && r.person === p.name).map((r) => tint(h('button', {
            type: 'button', class: 'ev' + (r.stage === 'quoted' ? ' q' : '') + (r.clash ? ' x' : '') + (cal.person !== 'All' && cal.person !== p.name ? ' dim' : ''),
            title: `${r.person}: ${r.shoot}${r.time ? ' · ' + r.time : ''} · ${dayShort(r.day)}${r.clash ? ' · Double-booked' : ''}`,
            onclick: (r.shoot_id ? () => openShoot(env.ctx, r.shoot_id!, 'home') : undefined) as EventListener | undefined,
          }, `${r.time ? r.time + ' ' : ''}${r.shoot}`), r.color)))),
      ]));
    return h('div', {},
      chips([{ v: 'All', label: 'All', n: n('All') }, ...people.map((p) => ({ v: p.name, label: p.name, n: n(p.name), color: p.color ?? 'var(--text3)' }))], cal.person,
        (v) => { cal.person = v; env.redraw(); }, 'Show one person'),
      h('div', { class: 'cc-lanes-w' }, grid),
      rows.length ? null : none('No shoots in the next 14 days.'));
  });
  return part('lanes', 'Crew calendars · next 14 days', body);
}

function needs(env: Env): HTMLElement {
  return part('crewneeds', 'Crew needs', h('p', { class: 'meta' }, 'Requests (gear, info, help, time off) land in the Crew hub as soon as they are sent. Reply and mark them done there.'),
    h('button', { type: 'button', class: 'btn', onclick: (() => env.ctx.go('crewhub', 'requests')) as EventListener }, 'Open crew requests'));
}

export function crew(d: CC, env: Env): HTMLElement {
  return section('crew', 'Crew', null, crewCards(d, env), lanes(d, env), needs(env));
}
