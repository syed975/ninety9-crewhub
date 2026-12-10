// Shoot extras (RSVP, shot list, reviews), gear and deliveries. RLS decides access:
// crew only answer RSVPs and tick shot lists on shoots they hold (holds_shoot in 0006),
// only the owner edits gear and writes reviews, crew read only their own reviews.
import { supabase } from './supabase';

export type Rsvp = 'yes' | 'no' | 'maybe' | 'here' | 'wrapped';
export const RSVPS: [Rsvp, string][] = [['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No'], ['here', "I'm here"], ['wrapped', 'Wrapped']];

export interface ShotItem { id: string; shoot_id: string; item: string; sort: number }
export interface ShotCheck { id: string; person_id: string; item_id: string | null; done: boolean }
export interface GearRow { id: string; name: string; holder_id: string | null; note: string | null }
export interface Review { id: string; person_id: string; shoot_id: string | null; stars: number | null; note: string | null; created_at: string; shoots?: { title: string; day: string | null } | null }
export interface Delivery { id: string; person_id: string; project: string; client_name: string | null; status: string; mega_link: string | null; tickets?: { kind: string | null } | null; people?: { name: string } | null }

const fail = (e: { message: string } | null) => (e ? e.message : null);

// ---------------------------------------------------------------- RSVP

export async function rsvps(shootIds: string[]): Promise<{ person_id: string; shoot_id: string; answer: Rsvp }[]> {
  if (!shootIds.length) return [];
  const { data } = await supabase.from('rsvps').select('person_id, shoot_id, answer').in('shoot_id', shootIds);
  return (data as { person_id: string; shoot_id: string; answer: Rsvp }[]) ?? [];
}

export async function setRsvp(personId: string, shootId: string, answer: Rsvp): Promise<string | null> {
  const { error } = await supabase.from('rsvps').upsert({ person_id: personId, shoot_id: shootId, answer }, { onConflict: 'person_id,shoot_id' });
  return fail(error);
}

// ---------------------------------------------------------------- shot list

export async function shotList(shootIds: string[]): Promise<ShotItem[]> {
  if (!shootIds.length) return [];
  const { data } = await supabase.from('shot_list').select('id, shoot_id, item, sort').in('shoot_id', shootIds).order('sort');
  return (data as ShotItem[]) ?? [];
}

export async function addShot(shootId: string, item: string, sort: number): Promise<string | null> {
  const { error } = await supabase.from('shot_list').insert({ shoot_id: shootId, item: item.trim(), sort });
  return fail(error);
}

export async function removeShot(id: string): Promise<string | null> {
  const { error } = await supabase.from('shot_list').delete().eq('id', id);
  return fail(error);
}

export async function shotChecks(shootIds: string[]): Promise<(ShotCheck & { shoot_id: string })[]> {
  if (!shootIds.length) return [];
  const { data } = await supabase.from('shot_checks').select('id, person_id, shoot_id, item_id, done').in('shoot_id', shootIds);
  return (data as (ShotCheck & { shoot_id: string })[]) ?? [];
}

// Tick or untick one item. The unique index is partial, so look up first instead of upsert.
export async function tickShot(personId: string, it: ShotItem, done: boolean, existing?: ShotCheck): Promise<string | null> {
  const { error } = existing
    ? await supabase.from('shot_checks').update({ done }).eq('id', existing.id)
    : await supabase.from('shot_checks').insert({ person_id: personId, shoot_id: it.shoot_id, item_id: it.id, item: it.item, done });
  return fail(error);
}

// ---------------------------------------------------------------- gear

export async function addGear(name: string): Promise<string | null> {
  const { error } = await supabase.from('gear').insert({ name: name.trim() });
  return fail(error);
}

export async function updateGear(id: string, patch: Partial<Pick<GearRow, 'holder_id' | 'note' | 'name'>>): Promise<string | null> {
  const { error } = await supabase.from('gear').update(patch).eq('id', id);
  return fail(error);
}

export async function removeGear(id: string): Promise<string | null> {
  const { error } = await supabase.from('gear').delete().eq('id', id);
  return fail(error);
}

// ---------------------------------------------------------------- reviews

// Crew get only their own (RLS); owner and partner get all.
export async function reviews(): Promise<Review[]> {
  const { data } = await supabase.from('reviews').select('id, person_id, shoot_id, stars, note, created_at, shoots(title, day)')
    .order('created_at', { ascending: false });
  return (data as unknown as Review[]) ?? [];
}

// One review per crew per shoot: update it if it exists, else add it.
export async function saveReview(personId: string, shootId: string, stars: number, note: string, existing?: Review): Promise<string | null> {
  const row = { stars, note: note.trim() || null };
  const { error } = existing
    ? await supabase.from('reviews').update(row).eq('id', existing.id)
    : await supabase.from('reviews').insert({ ...row, person_id: personId, shoot_id: shootId });
  return fail(error);
}

// ---------------------------------------------------------------- deliveries

// Edits with their MEGA links. Crew get their own; owner and partner get everyone's.
export async function deliveries(): Promise<Delivery[]> {
  const { data } = await supabase.from('edits')
    .select('id, person_id, project, client_name, status, mega_link, tickets(kind), people!person_id(name)')
    .order('updated_at', { ascending: false }).limit(200);
  return (data as unknown as Delivery[]) ?? [];
}

// Where the files go in MEGA (Rules.md): Clients/<Client>/<Project group>/<Deliverable type>
export function megaPath(d: Pick<Delivery, 'client_name' | 'project' | 'tickets'>): string {
  const type = d.tickets?.kind?.replace(/ editing$/i, '') || 'Edit';
  return ['Clients', d.client_name || 'No client', d.project.replace(/ – edit$/, ''), type].join('/');
}
