// Reads and writes for Team, Resources and onboarding (0023). Same rule as data.ts and hub.ts:
// RLS decides what comes back; these helpers only ask. No money anywhere in here.
import { supabase } from './supabase';
import { remember } from './offline';
import type { Role } from './auth';

const fail = (e: { message: string } | null) => (e ? e.message : null);

// ---------------------------------------------------------------- team cards

/** Public card fields only (team_cards() never returns contact details or pay). */
export interface Card {
  id: string; name: string; role: Role; color: string | null; skills: string[]; level: string | null;
  role_note: string | null; photo_url: string | null; portfolio_url: string | null; instagram: string | null; gear: string[];
}

/** null = couldn't load and nothing saved on this phone. */
export async function teamCards(): Promise<Card[] | null> {
  const { data, error } = await supabase.rpc('team_cards');
  return remember<Card[] | null>('team_cards', error ? null : (data as Card[]) ?? [], null);
}

export async function teamCard(id: string): Promise<Card | null> {
  const { data, error } = await supabase.rpc('team_cards', { pid: id });
  const rows = await remember<Card[]>(`team_card:${id}`, error ? null : (data as Card[]) ?? [], []);
  return rows[0] ?? null;
}

export interface PersonShoot { shoot_id: string; day: string; start_time: string | null; end_time: string | null; title: string; kind: string | null; place: string | null; client: string | null }

/** Confirmed shoots this person holds, next 30 days (private clients as job type only). */
export async function personShoots(id: string): Promise<PersonShoot[]> {
  const { data, error } = await supabase.rpc('team_person_shoots', { pid: id, days: 30 });
  return remember(`team_person_shoots:${id}`, error ? null : (data as PersonShoot[]) ?? [], []);
}

/** The person's own card links. Empty strings clear them. */
export async function saveCardLinks(personId: string, v: { photo_url: string; portfolio_url: string; instagram: string }): Promise<string | null> {
  const photo = v.photo_url.trim(), portfolio = v.portfolio_url.trim();
  const ig = v.instagram.trim().replace(/^@/, '').replace(/^https:\/\/(www\.)?instagram\.com\//i, '').replace(/\/.*$/, '');
  if (photo && !/^https:\/\/\S+$/.test(photo)) return 'Photo link must start with https://';
  if (portfolio && !/^https:\/\/\S+$/.test(portfolio)) return 'Portfolio link must start with https://';
  if (ig && !/^[A-Za-z0-9._]{1,30}$/.test(ig)) return 'Instagram: just the handle, like ninety9studios';
  const { error } = await supabase.from('profiles')
    .upsert({ person_id: personId, photo_url: photo || null, portfolio_url: portfolio || null, instagram: ig || null });
  return fail(error);
}

// ---------------------------------------------------------------- gear people own

export interface OwnGear { id: string; person_id: string; item: string; note: string | null }

export async function gearOf(personId: string): Promise<OwnGear[]> {
  const { data, error } = await supabase.from('person_gear').select('id, person_id, item, note').eq('person_id', personId).order('item');
  return remember(`person_gear:${personId}`, error ? null : (data as OwnGear[]) ?? [], []);
}

export async function addGear(personId: string, item: string, note: string): Promise<string | null> {
  if (!item.trim()) return 'Type what the gear is.';
  const { error } = await supabase.from('person_gear').insert({ person_id: personId, item: item.trim().slice(0, 80), note: note.trim().slice(0, 200) || null });
  return fail(error);
}

export async function removeGear(id: string): Promise<string | null> {
  const { error } = await supabase.from('person_gear').delete().eq('id', id);
  return fail(error);
}

// ---------------------------------------------------------------- onboarding

export type Step = 'installed' | 'push' | 'notifications' | 'slack' | 'profile' | 'mega' | 'rules_read' | 'contract' | 'w9' | 'shadowed';
export interface StepRow { person_id: string; name: string; color: string | null; step: Step; ord: number; done: boolean; done_at: string | null }

export const STEP_LABEL: Record<Step, string> = {
  installed: 'App on your home screen',
  push: 'Notifications on',
  notifications: 'Notifications on', // before 0083 (saved lists on a phone)
  slack: 'Slack linked',
  profile: 'Profile done',
  mega: 'Connect MEGA',
  rules_read: 'Read the ground rules',
  contract: 'Contract signed',
  w9: 'W-9 received',
  shadowed: 'First shoot shadowed',
};
/** Ticked by Zuhayr. */
export const OWNER_STEPS: Step[] = ['contract', 'w9', 'shadowed'];
/** Worked out from live data (push subscription on any device ('push', 0083), Slack ID, setup, MEGA share 0043); can't be ticked by hand. */
export const AUTO_STEPS: Step[] = ['push', 'notifications', 'slack', 'profile', 'mega'];

/** Crew: own steps. Owner: every non-owner. Partner: every crew member. null = couldn't load. */
export async function onboarding(): Promise<StepRow[] | null> {
  const { data, error } = await supabase.rpc('onboarding_progress');
  return remember<StepRow[] | null>('onboarding', error ? null : (data as StepRow[]) ?? [], null);
}

/** The person ticks 'installed' or 'rules_read' for themselves. */
export async function tickMine(step: 'installed' | 'rules_read'): Promise<string | null> {
  const { error } = await supabase.rpc('tick_onboarding', { what: step });
  return fail(error);
}

/** Owner ticks or unticks a step for someone. */
export async function setStep(personId: string, step: Step, done: boolean, by: string): Promise<string | null> {
  const { error } = done
    ? await supabase.from('onboarding_steps').upsert({ person_id: personId, step, done_by: by, done_at: new Date().toISOString() })
    : await supabase.from('onboarding_steps').delete().eq('person_id', personId).eq('step', step);
  return fail(error);
}

// ---------------------------------------------------------------- resources

export const CATEGORIES = ['How we shoot', 'Gear', 'Editing', 'Delivery', 'Policies', 'Templates', 'Links'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Resource {
  id: string; title: string; category: Category; body: string; url: string | null;
  pinned: boolean; sort: number; hub_key: string | null; updated_at: string;
}

/** null = couldn't load and nothing saved on this phone. */
export async function resources(): Promise<Resource[] | null> {
  const { data, error } = await supabase.from('resources')
    .select('id, title, category, body, url, pinned, sort, hub_key, updated_at')
    .order('pinned', { ascending: false }).order('sort').order('title');
  return remember<Resource[] | null>('resources', error ? null : (data as Resource[]) ?? [], null);
}

export async function saveResource(r: Partial<Resource> & { title: string }, personId: string): Promise<string | null> {
  const url = (r.url ?? '').trim();
  if (!r.title.trim()) return 'Give it a title.';
  if (url && !/^https:\/\/\S+$/.test(url)) return 'Link must start with https://';
  const row = { title: r.title.trim(), category: r.category, body: r.body ?? '', url: url || null, pinned: !!r.pinned, sort: r.sort ?? 100, updated_by: personId };
  const { error } = r.id
    ? await supabase.from('resources').update(row).eq('id', r.id)
    : await supabase.from('resources').insert(row);
  return fail(error);
}

export async function deleteResource(id: string): Promise<string | null> {
  const { error } = await supabase.from('resources').delete().eq('id', id);
  return fail(error);
}
