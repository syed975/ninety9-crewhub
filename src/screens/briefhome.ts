// Job brief (0048) bits for Home: the day-of card's top 3 lines and the Needs you rows.
// Kept apart from brief.ts (the editor) so Home's first download stays small.
import { h } from '../lib/dom';
import { delivShort } from '../lib/briefpkg';
import { openShoot } from '../lib/shootlink';
import { day } from '../lib/when';
import type { HomeBriefs } from '../lib/brief';
import type { Ctx } from '../modules/types';

const btn = (label: string, on: () => void, cls = 'btn small') => h('button', { type: 'button', class: cls, onclick: on as EventListener }, label);


/** The day-of card's top 3 lines from the brief, plus Full brief. */
export function dayOfBrief(ctx: Ctx, hb: HomeBriefs | null | undefined, shootId: string): HTMLElement[] {
  const d = hb?.dayof;
  if (!d || d.shoot_id !== shootId) return [];
  const x = d.body;
  const out: [string, string][] = [];
  if (x.must_shots) out.push(['Must-have: ', x.must_shots.split('\n')[0]]);
  if (d.contact?.name || d.contact?.phone) out.push(['Contact: ', [d.contact.name, d.contact.phone].filter(Boolean).join(' · ')]);
  const dv = delivShort(x.deliverables);
  if (dv) out.push(['Deliver: ', dv]);
  if (x.dress) out.push(['Wear: ', x.dress]);
  if (x.access) out.push(['Access: ', x.access]);
  const items = out.slice(0, 3).map(([k, v]) => h('li', {}, h('b', {}, k), v));
  return [
    ...(items.length ? [h('ul', { class: 'do-list bf-dayof' }, ...items)] : []),
    h('div', { class: 'actions mt8' }, d.updated ? h('span', { class: 'chip wn' }, 'Brief updated') : null,
      btn('Full brief', () => openShootAtHome(ctx, shootId))),
  ];
}
function openShootAtHome(ctx: Ctx, id: string): void {
  openShoot(ctx, id, 'home');
  let tries = 0;
  const t = window.setInterval(() => {
    const el = document.getElementById('sec-brief');
    if (el || ++tries > 30) { window.clearInterval(t); el?.scrollIntoView({ block: 'start' }); }
  }, 100);
}

export interface BriefNeed { rank: number; chip: [string, string]; title: string; detail: string; actions: HTMLElement[] }

/** Zuhayr: "Brief missing: contact, address" for shoots in the next 72 hours. */
export function ownerBriefNeeds(hb: HomeBriefs | null | undefined, ctx: Ctx, today: string): BriefNeed[] {
  return (hb?.missing ?? []).map((m) => ({
    rank: m.day === today ? 0.9 : 1.4, chip: ['Brief', 'wn'] as [string, string],
    title: `Brief missing: ${m.missing.join(', ')}`,
    detail: [m.title, day(m.day, today), m.start_time].filter(Boolean).join(' · '),
    actions: [btn('Fill', () => openShootAtHome(ctx, m.shoot_id))],
  }));
}

/** Crew: briefs Zuhayr changed since they took the job, not opened yet. */
export function crewBriefNeeds(hb: HomeBriefs | null | undefined, ctx: Ctx): BriefNeed[] {
  const skip = hb?.dayof?.updated ? hb.dayof.brief_id : null; // already on the day-of card
  return (hb?.updated ?? []).filter((u) => u.brief_id !== skip).map((u) => ({
    rank: 1.3, chip: ['Brief', 'in'] as [string, string], title: 'Brief updated', detail: u.title,
    actions: [btn('Open', () => (u.shoot_id ? openShootAtHome(ctx, u.shoot_id) : ctx.go('jobs', 'edit')))],
  }));
}
