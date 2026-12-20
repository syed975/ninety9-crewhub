// Me (0032, Slate): with 4 tabs and no More, every other page is reached from Me.
//   - under the profile: My hours (own hours and pay, crew) and Inbox, with live counts
//   - "Everything else": the tabs this person can open that aren't in their bar, grouped by
//     hub (Shoots, Edits, Crew, Money, Office), each with a live count ("Payroll · 1 period
//     ready"). Money shows only when the server sends money counts (owner, partner with
//     partner_money); the Pay/Payroll/Quotes tabs follow the same rule in the registry.
// The list comes from the shell's nav (ctx.nav), so module switches and roles apply.
import { h } from '../lib/dom';
import { icon } from '../lib/icons';
import { countFor, hubCounts, type HubCounts } from '../lib/hubs';
import type { Ctx } from '../modules/types';

// Shown on Me itself (profile block) rather than in the hub list.
const ON_ME = ['me', 'inbox', 'hours', 'home'];
const HUBS = ['Shoots', 'Edits', 'Crew', 'Sales', 'Money', 'Office'];

/** One tappable page row: label, count words, chevron. */
export function pageRow(ctx: Ctx, key: string, label: string, count: string | null, section?: string): HTMLElement {
  return h('button', { type: 'button', class: 'row tap hub-row', 'data-tab': key, onclick: (() => ctx.go(key, section)) as EventListener },
    h('span', { class: 'grow' }, h('b', {}, label), count ? h('span', { class: 'meta block' }, count) : null),
    icon('chevron', 'chev'));
}

/** Add the Me extras to the Me screen (see the top of this file). */
export async function withEverything(ctx: Ctx, el: HTMLElement): Promise<HTMLElement> {
  const counts = await hubCounts();
  const role = ctx.me.role;
  const nav = ctx.nav?.() ?? { bar: [], more: [] };
  const all = [...nav.bar, ...nav.more.flatMap((g) => g.tabs)];
  const has = (k: string) => all.some((t) => t.key === k);

  // My hours (own only) and Inbox, under the profile.
  const mine = h('div', { class: 'section', id: 'sec-mine' }, h('div', { class: 'list' },
    has('hours') ? pageRow(ctx, 'hours', role === 'crew' ? 'My hours and pay' : 'Hours', role === 'crew' ? countFor('hours', counts, role) : null) : null,
    has('inbox') ? pageRow(ctx, 'inbox', 'Inbox', countFor('inbox', counts, role)) : null));
  el.firstElementChild ? el.firstElementChild.after(mine) : el.prepend(mine);

  const rest = everythingElse(ctx, nav.more, counts);
  const phone = el.querySelector('#sec-phone');
  if (phone) phone.before(rest); else el.append(rest);
  return el;
}

function everythingElse(ctx: Ctx, groups: { group: string; tabs: { key: string; label: string }[] }[], counts: HubCounts | null): HTMLElement {
  const role = ctx.me.role;
  const shown = groups
    .map((g) => ({ group: g.group, tabs: g.tabs.filter((t) => !ON_ME.includes(t.key)) }))
    .filter((g) => g.tabs.length && g.group !== 'You')
    .sort((a, b) => rank(a.group) - rank(b.group));
  if (!shown.length) return h('div', {});
  return h('section', { class: 'section', id: 'sec-everything' }, h('h2', {}, 'Everything else'),
    ...shown.map((g) => h('div', { class: 'hub-group', 'data-hub': g.group }, h('h3', {}, g.group),
      h('div', { class: 'list' }, ...g.tabs.map((t) => pageRow(ctx, t.key, t.label, countFor(t.key, counts, role)))))));
}
const rank = (g: string) => (HUBS.includes(g) ? HUBS.indexOf(g) : HUBS.length);
