// F68: "My shoots" on crew Home. The frame's hero shows the next shoot; this card lists the
// other shoot tickets this person holds, soonest first, so their week is on Home without
// opening Jobs. One small read after Home has drawn (RLS: crew read their own tickets), kept
// for 30 seconds so Home's live redraws don't ask again. The card hides itself when empty.
import { h } from '../lib/dom';
import { supabase } from '../lib/supabase';
import type { HomeData } from '../lib/home';
import { openShoot } from '../lib/shootlink';
import { day } from '../lib/when';
import type { Ctx } from '../modules/types';

interface Mine { id: string; shoot_id: string | null; title: string; day: string | null; start_time: string | null; place: string | null }

let cache: { who: string; at: number; rows: Mine[] } | null = null;

async function myShoots(me: string, today: string): Promise<Mine[] | null> {
  if (cache && cache.who === me && Date.now() - cache.at < 30_000) return cache.rows;
  const { data, error } = await supabase.from('tickets')
    .select('id, shoot_id, title, day, start_time, place')
    .eq('person_id', me).eq('part', 'shoot').in('status', ['grabbed', 'in_progress'])
    .gte('day', today).order('day', { ascending: true }).limit(6);
  if (error) return null;
  cache = { who: me, at: Date.now(), rows: (data as Mine[]) ?? [] };
  return cache.rows;
}

export function myShootsCard(d: HomeData, ctx: Ctx): HTMLElement | null {
  if (d.role !== 'crew') return null;
  const box = h('div', { class: 'hlist', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
  void myShoots(ctx.me.id, d.today).then((rows) => {
    const card = box.closest<HTMLElement>('.hcard');
    box.removeAttribute('aria-busy');
    if (rows === null) { box.replaceChildren(h('p', { class: 'meta muted' }, "Didn't load. Pull down to try again.")); return; }
    // The next shoot is already the big card at the top.
    const list = rows.filter((t) => t.id !== d.next?.ticket_id).slice(0, 4);
    if (!list.length) { if (card) card.hidden = true; return; }
    box.replaceChildren(...list.map((t) => h('button', {
      type: 'button', class: 'hrow tap', onclick: (() => (t.shoot_id ? openShoot(ctx, t.shoot_id, 'home') : ctx.go('jobs', 'shoot'))) as EventListener,
    }, h('span', { class: 'when' }, t.day ? day(t.day, d.today) : 'No date'),
    h('span', { class: 'grow' }, h('b', {}, t.title), h('span', { class: 'meta block' }, [t.start_time ?? 'Time TBD', t.place].filter(Boolean).join(' · '))))));
  });
  return box;
}
