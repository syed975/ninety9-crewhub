// Team (Zuhayr) / Crew (Huzaifa): the people hub (0032, Slate). One screen that says who's on
// now and what's waiting, then the people pages one tap down:
//   - On now: clocked in, or checked in on a shoot today (hub_counts(), first names)
//   - Pages: hours to approve, availability, onboarding, resources, crew hub, people, posts
//   - The crew list; tap a name for their team page
//   - Money (Zuhayr only): pay, payroll, quotes with their counts
// Counts are one call (hub_counts()). A page shows only when this person has that tab.
import { h } from '../lib/dom';
import { hubCounts, countFor } from '../lib/hubs';
import { teamList } from '../lib/hub';
import type { Ctx } from '../modules/types';
import { pageRow } from './everything';
import { avatar } from './team';
import { emptyState } from './ui';

export async function teamHubScreen(ctx: Ctx): Promise<HTMLElement> {
  const role = ctx.me.role;
  if (role === 'crew') return h('p', { class: 'empty' }, 'This page is for Zuhayr and Huzaifa.');
  const [counts, team] = await Promise.all([hubCounts(), teamList()]);
  const nav = ctx.nav?.() ?? { bar: [], more: [] };
  const tabs = [...nav.bar, ...nav.more.flatMap((g) => g.tabs)];
  const label = (k: string) => tabs.find((t) => t.key === k)?.label;
  const row = (k: string, text?: string, count = countFor(k, counts, role), section?: string) =>
    label(k) ? pageRow(ctx, k, text ?? label(k)!, count, section) : null;
  const on = counts?.on_now ?? [];
  const money = counts?.money;

  const pages = [
    // Approving hours is in Pay (money): only when the money counts came back.
    money ? row('pay', 'Hours to approve', countFor('pay', counts, role)) : null,
    row('free'),
    row('avail', 'My availability'),
    row('team', 'Onboarding', counts?.onboarding ? `${counts.onboarding} not done` : null),
    row('resources'),
    row('crewhub'),
    row('people', undefined, null),
    row('hub', 'Posts', null),
  ].filter((x): x is HTMLElement => !!x);

  const crew = team.filter((p) => p.role !== 'owner');
  return h('div', { class: 'teamhub' },
    h('section', { class: 'section', id: 'sec-now' }, h('h2', {}, 'On now'),
      counts === null ? h('p', { class: 'empty' }, "Didn't load. Pull down to try again.")
        : on.length ? h('div', { class: 'list' }, ...on.map((p) => h('button', { type: 'button', class: 'row tap', onclick: (() => ctx.openPerson(p.id)) as EventListener },
          h('span', { class: 'grow' }, h('b', {}, p.name)), h('span', { class: 'chip on' }, p.what))))
        : h('p', { class: 'empty' }, 'Nobody is clocked in or checked in right now.')),
    h('section', { class: 'section', id: 'sec-pages' }, h('div', { class: 'list' }, ...pages)),
    h('section', { class: 'section', id: 'sec-crew' }, h('h3', {}, `Crew (${crew.length})`),
      crew.length ? h('div', { class: 'list' }, ...crew.map((p) => h('button', { type: 'button', class: 'row tap', onclick: (() => ctx.openPerson(p.id)) as EventListener },
        // Each person's own color (people.color), as their initial; no color set = neutral.
        avatar({ name: p.name, color: p.color, photo_url: null }),
        h('span', { class: 'grow' }, h('b', {}, p.name), h('span', { class: 'meta block' }, p.skills.join(', ') || p.role)),
        on.some((x) => x.id === p.id) ? h('span', { class: 'chip on' }, 'On now') : null)))
        : emptyState('No crew yet.', ['Add people', () => ctx.go('people')])),
    // Money hub: Zuhayr only (the partner reaches Pay/Payroll/Quotes from Me when money is on).
    role === 'owner' && money ? h('section', { class: 'section', id: 'sec-money' }, h('h3', {}, 'Money'),
      h('div', { class: 'list' }, row('pay'), row('payroll'), row('quote'))) : null);
}
