// Reads and writes for the HUB System screens: Team HUB, team pages, Crew hub, Command,
// Creative and Settings. Same rule as data.ts: everything goes through RLS, these helpers
// just ask. Money is only ever read by the owner screens (RLS blocks it for anyone else).
import { supabase } from './supabase';
import { remember } from './offline';
import { forgetFrame, once } from './frame';
import type { Role } from './auth';

const fail = (e: { message: string } | null) => (e ? e.message : null);

// ---------------------------------------------------------------- modules registry (0010)

export interface ModuleRow { key: string; label: string; enabled: boolean; roles: Role[]; sort: number; config: Record<string, unknown> }

// null = couldn't read it (offline with nothing saved): the shell falls back to the built-in list.
export async function moduleRows(): Promise<ModuleRow[] | null> {
  const { data, error } = await supabase.from('modules').select('key, label, enabled, roles, sort, config').order('sort');
  return remember<ModuleRow[] | null>('modules', error ? null : (data as ModuleRow[]) ?? [], null);
}

/** moduleRows() once per app load for the shell (F49, frame.ts). */
export const frameModules = () => once('modules', moduleRows);

export async function saveModule(key: string, patch: Partial<Omit<ModuleRow, 'key'>>): Promise<string | null> {
  forgetFrame('modules');
  const { error } = await supabase.from('modules').update(patch).eq('key', key);
  return fail(error);
}

// Slack workspace invite link (0013). Owner only (settings RLS). Empty clears it.
export async function setSlackInvite(url: string): Promise<string | null> {
  const v = url.trim();
  if (v && !/^https:\/\/\S+$/.test(v)) return 'Paste the full link, starting with https://';
  const { error } = await supabase.from('settings').update({ slack_invite_url: v || null }).eq('id', 1);
  return fail(error);
}

export async function setPartnerMoney(on: boolean): Promise<string | null> {
  const { error } = await supabase.from('settings').update({ partner_money: on }).eq('id', 1);
  return fail(error);
}

// ---------------------------------------------------------------- Team HUB (0009)

export interface HubBlock { key: string; title: string; body: string; sort: number }
export interface ScheduleRow { shoot_id: string; day: string; start_time: string | null; end_time: string | null; title: string; kind: string | null; place: string | null; client: string | null; crew: string | null }
export interface TeamMember { id: string; name: string; role: Role; skills: string[]; color: string | null }
export interface Post { id: string; body: string; pinned: boolean; created_at: string; author_id: string | null }

export async function hubBlocks(): Promise<HubBlock[]> {
  const { data, error } = await supabase.from('hub_blocks').select('key, title, body, sort').order('sort');
  return remember('hub_blocks', error ? null : (data as HubBlock[]) ?? [], []);
}

export async function saveHubBlock(key: string, body: string, personId: string): Promise<string | null> {
  const { error } = await supabase.from('hub_blocks').update({ body, updated_by: personId }).eq('key', key);
  return fail(error);
}

// Confirmed (Scheduled) shoots only; private clients come back as job type only.
export async function teamSchedule(days = 14): Promise<ScheduleRow[]> {
  const { data, error } = await supabase.rpc('team_schedule', { days });
  return remember(`team_schedule:${days}`, error ? null : (data as ScheduleRow[]) ?? [], []);
}

export async function teamList(): Promise<TeamMember[]> {
  const { data, error } = await supabase.rpc('team_list');
  return remember('team_list', error ? null : (data as TeamMember[]) ?? [], []);
}

export async function posts(limit = 8): Promise<Post[]> {
  const { data, error } = await supabase.from('board').select('id, body, pinned, created_at, author_id')
    .order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(limit);
  return remember('board', error ? null : (data as Post[]) ?? [], []);
}

export async function pinPost(id: string, pinned: boolean): Promise<string | null> {
  const { error } = await supabase.from('board').update({ pinned }).eq('id', id);
  return fail(error);
}

export async function removePost(id: string): Promise<string | null> {
  const { error } = await supabase.from('board').delete().eq('id', id);
  return fail(error);
}

// ---------------------------------------------------------------- crew requests (Ask Zuhayr)

export interface Need { id: string; person_id: string; kind: string; body: string; status: string; reply: string | null; created_at: string; people?: { name: string } | null }

// Owner: everyone's. Partner: everyone's except Zuhayr's (RLS). Crew: their own.
export async function allNeeds(limit = 60): Promise<Need[]> {
  const { data } = await supabase.from('needs').select('id, person_id, kind, body, status, reply, created_at, people!person_id(name)')
    .order('created_at', { ascending: false }).limit(limit);
  return (data as unknown as Need[]) ?? [];
}

// Open requests (badge on Crew hub for the owner). 0 on any error.
export async function openNeedCount(): Promise<number> {
  const { count, error } = await supabase.from('needs').select('id', { count: 'exact', head: true }).eq('status', 'open');
  return error ? 0 : count ?? 0;
}

export async function replyNeed(id: string, reply: string, close: boolean, personId: string): Promise<string | null> {
  const patch: Record<string, unknown> = { reply: reply.trim() || null, replied_by: personId, replied_at: new Date().toISOString() };
  if (close) patch.status = 'done';
  const { error } = await supabase.from('needs').update(patch).eq('id', id);
  return fail(error);
}

// ---------------------------------------------------------------- edit queues

export interface QueueEdit { id: string; person_id: string; project: string; client_name: string | null; due: string | null; status: string; priority: number; revisions: number; note: string | null; changes_requested?: boolean; review_link?: string | null; people?: { name: string } | null }

export async function editQueue(): Promise<QueueEdit[]> {
  const { data } = await supabase.from('edits')
    .select('id, person_id, project, client_name, due, status, priority, revisions, note, changes_requested, review_link, people!person_id(name)')
    .neq('status', 'Delivered').order('due', { ascending: true, nullsFirst: false });
  return (data as unknown as QueueEdit[]) ?? [];
}

export async function updateQueueEdit(id: string, patch: Partial<Pick<QueueEdit, 'status' | 'due' | 'revisions' | 'priority'>>): Promise<string | null> {
  const { error } = await supabase.from('edits').update(patch).eq('id', id);
  return fail(error);
}

// ---------------------------------------------------------------- Creative (partner): no money anywhere

export interface Workload { person_id: string; name: string; color: string | null; booked: number; quoted: number; next_day: string | null; next_time: string | null }
export interface ShootRow { id: string; day: string | null; start_time: string | null; title: string; kind: string | null; place: string | null; status: string; est_hours: number; crew_ids: string[]; clients?: { name: string } | null }
export interface Deliverable {
  id: string; client: string | null; project: string; deliverable: string | null; type: string;
  holder_id: string | null; step: string; due: string | null; notes: string | null;
}

export async function workload(days = 14): Promise<Workload[]> {
  const { data } = await supabase.rpc('crew_workload', { days });
  return (data as Workload[]) ?? [];
}

// Shoots in a date window (owner/partner read all shoots; crew never see Tentative ones).
export async function shootsBetween(from: string, to: string): Promise<ShootRow[]> {
  const { data } = await supabase.from('shoots')
    .select('id, day, start_time, title, kind, place, status, est_hours, crew_ids, clients(name)')
    .gte('day', from).lte('day', to).in('status', ['scheduled', 'tentative']).order('day').order('start_time');
  return (data as unknown as ShootRow[]) ?? [];
}

export async function deliverables(): Promise<Deliverable[]> {
  const { data } = await supabase.from('deliverables')
    .select('id, client, project, deliverable, type, holder_id, step, due, notes').order('due', { ascending: true, nullsFirst: false });
  return (data as Deliverable[]) ?? [];
}

export async function saveDeliverable(row: Partial<Deliverable> & { project?: string }, personId: string): Promise<string | null> {
  const { id, ...rest } = row;
  const { error } = id
    ? await supabase.from('deliverables').update(rest).eq('id', id)
    : await supabase.from('deliverables').insert({ ...rest, created_by: personId });
  return fail(error);
}

// ---------------------------------------------------------------- Command (owner)

export interface SyncState { source: string; last_synced: string | null; last_error: string | null }
export interface SyncLog { at: string; source: string; ok: boolean; message: string | null }

export async function syncStatus(): Promise<{ state: SyncState[]; errors: SyncLog[] }> {
  const [{ data: state }, { data: errors }] = await Promise.all([
    supabase.from('sync_state').select('source, last_synced, last_error').order('source'),
    supabase.from('sync_log').select('at, source, ok, message').eq('ok', false).order('at', { ascending: false }).limit(30), // setup ones are filtered out on Command (F24)
  ]);
  return { state: (state as SyncState[]) ?? [], errors: (errors as SyncLog[]) ?? [] };
}

export async function rsvpsFor(shootIds: string[]): Promise<{ person_id: string; shoot_id: string; answer: string }[]> {
  if (!shootIds.length) return [];
  const { data } = await supabase.from('rsvps').select('person_id, shoot_id, answer').in('shoot_id', shootIds);
  return data ?? [];
}

// One person (for a team page). Null when RLS says no: crew asking for someone else.
export async function personRow(id: string): Promise<{ id: string; name: string; role: Role; email: string | null; phone: string | null; active: boolean; setup_done: boolean; last_seen_at: string | null } | null> {
  const { data } = await supabase.from('people').select('id, name, role, email, phone, active, setup_done, last_seen_at').eq('id', id).maybeSingle();
  return data ?? null;
}
