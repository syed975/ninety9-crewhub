// Team: the crew directory everyone can open. One card per person: avatar, name, level,
// skills. Tapping a card opens their team page (person.ts): teammates get the public card
// only (team_cards(), 0023: no phone, email or pay); Zuhayr and Huzaifa get the full page.
// Huzaifa also sees everyone's onboarding progress here (Zuhayr has it in Crew hub).
import { h } from '../lib/dom';
import { teamCards, type Card } from '../lib/team';
import type { Ctx } from '../modules/types';
import { onboardingSection } from './onboarding';
import '../styles/team.css';

const SAFE_COLOR = /^#[0-9a-f]{3,8}$/i;

/** Photo if they set one, else their initial on their color. SVG fill, not a style attribute (CSP). */
export function avatar(c: Pick<Card, 'name' | 'color' | 'photo_url'>, size: 'sm' | 'lg' = 'sm'): Element {
  if (c.photo_url && /^https:\/\//.test(c.photo_url)) {
    return h('img', { class: 'av av-' + size, src: c.photo_url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('class', 'av av-' + size);
  svg.setAttribute('aria-hidden', 'true');
  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '20'); circle.setAttribute('cy', '20'); circle.setAttribute('r', '20');
  circle.setAttribute('fill', c.color && SAFE_COLOR.test(c.color.trim()) ? c.color.trim() : 'currentColor');
  const t = document.createElementNS(ns, 'text');
  t.setAttribute('x', '20'); t.setAttribute('y', '21'); t.setAttribute('text-anchor', 'middle'); t.setAttribute('dominant-baseline', 'middle');
  t.setAttribute('class', 'av-initial');
  t.textContent = (c.name.trim()[0] || '?').toUpperCase();
  svg.append(circle, t);
  return svg;
}

export const roleName = (r: string) => (r === 'owner' ? 'Owner' : r === 'partner' ? 'Partner' : 'Crew');

export async function teamScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me } = ctx;
  const cards = await teamCards();
  // "Crew list" for Zuhayr and Huzaifa (their bar has the Team / Crew hub), "Team" for crew.
  const root = h('div', {}, h('h2', {}, me.role === 'crew' ? 'Team' : 'Crew list'));
  if (cards === null) return (root.append(h('p', { class: 'empty' }, 'The team didn\'t load. Pull down to try again.')), root);
  if (!cards.length) return (root.append(h('p', { class: 'empty' }, 'No one on the team yet.')), root);

  // Your own card first, so editing your links and gear is one tap away.
  const sorted = [...cards.filter((c) => c.id === me.id), ...cards.filter((c) => c.id !== me.id)];
  root.append(h('div', { class: 'cards' }, ...sorted.map((c) => h('button', {
    type: 'button', class: 'tcard', onclick: (() => ctx.openPerson(c.id)) as EventListener,
    'aria-label': `${c.name}${c.id === me.id ? ' (you)' : ''}, open card`,
  },
    avatar(c),
    h('div', { class: 'tcard-body' },
      h('div', { class: 'tcard-name' }, h('b', {}, c.name), c.id === me.id ? h('span', { class: 'meta muted' }, 'You') : null),
      h('div', { class: 'meta muted' }, [roleName(c.role), c.level].filter(Boolean).join(' · ')),
      c.skills.length ? h('div', { class: 'chips' }, ...c.skills.map((s) => h('span', { class: 'chip' }, s))) : null)))));

  if (me.role === 'partner') root.append(await onboardingSection(ctx));
  return root;
}
