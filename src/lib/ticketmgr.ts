// Tickets screen data (F62, 0074): every ticket for Zuhayr (Huzaifa reads), the To-ticket inbox, and the
// writes. Every write goes through a tm_* function, which also queues the Notion write-back.
import { supabase } from './supabase';

export type TmStatus = 'open' | 'grabbed' | 'in_progress' | 'done' | 'cancelled';
export interface TmRow {
  id: string; group_id: string; shoot_id: string | null; part: 'shoot' | 'edit' | 'design'; status: TmStatus;
  title: string; job: string; kind: string | null; part_kind: string | null; client: string | null;
  day: string | null; due: string | null; start_time: string | null; end_time: string | null; place: string | null;
  call_time: string | null; hours: number | null; note: string | null;
  person: { id: string; name: string; color: string | null } | null;
  shoot_status: string | null; spots: number | null; live_spots: number | null; notion: boolean; posted: boolean; created_at: string;
  write: { status: 'queued' | 'working' | 'done' | 'error'; error: string | null; at: string } | null;
  removal: { id: string; reason: string | null; at: string } | null;
}

export interface InboxItem {
  from: 'proposal' | 'win'; id: string; source: string; type: 'shoot' | 'edit' | 'retainer' | 'meeting'; client: string;
  day: string | null; start_time: string | null; place: string | null; kind: string | null; who?: string | null; quote: string | null;
  app: string; person_id?: string | null; created_at: string; hours?: number; crew?: string[];
  cadence?: 'weekly' | 'biweekly' | 'monthly' | null; weekday?: number | null; deliverables?: string | null;
  meet_with?: string | null; minutes?: number | null; link?: string | null; confidence?: string | null;
  check_year: boolean; past: boolean;
}

/** null = didn't load, or not for this person. */
export async function tmList(): Promise<TmRow[] | null> {
  const { data, error } = await supabase.rpc('tm_list', {});
  return error || !Array.isArray(data) ? null : (data as TmRow[]);
}
export async function tmInbox(): Promise<InboxItem[] | null> {
  const { data, error } = await supabase.rpc('tm_inbox');
  return error || !Array.isArray(data) ? null : (data as InboxItem[]);
}

const why = (m: string) => (
  /OWNER_ONLY|NOT_ALLOWED/.test(m) ? 'Only Zuhayr can do this.'
  : /NOT_FOUND/.test(m) ? 'That one changed. Pull down to refresh.'
  : /NO_DATE/.test(m) ? 'Pick a date.'
  : /PAST_DATE/.test(m) ? 'That date has passed.'
  : /BAD_SPOTS/.test(m) ? 'Spots are 1 to 4.'
  : /BAD_HOURS/.test(m) ? 'Hours are 0 to 24.'
  : /NO_PERSON/.test(m) ? 'Pick someone on the team.'
  : /ALREADY_THEIRS/.test(m) ? "It's already theirs."
  : /TICKET_TAKEN/.test(m) ? 'Someone has it now. Refresh.'
  : /NOT_HELD/.test(m) ? 'Nobody has it.'
  : /NOTHING_OPEN/.test(m) ? 'Nothing open on this job to post.'
  : /NOT_BOOKED/.test(m) ? 'Only booked shoots go to #tickets.'
  : /CREWED/.test(m) ? 'Notion has crew on it, so it stays off #tickets.'
  : /TOO_LATE/.test(m) ? 'Undo ran out (24 hours).'
  : "That didn't go through. Try again.");

export interface TmSave {
  group_id?: string | null; kind: string | null; title: string | null; client: string | null; day: string | null;
  start_time: string | null; end_time: string | null; place: string | null; call_time: string | null; hours: number | null;
  note: string | null; spots: number; due: string | null; crew?: string[]; source?: { from: 'proposal' | 'win'; id: string } | null;
}
export async function tmSave(p: TmSave): Promise<{ group_id: string; shoot_id: string | null; kept: number } | { error: string }> {
  const { data, error } = await supabase.rpc('tm_save', { p });
  return error || !data ? { error: why(error?.message ?? '') } : (data as { group_id: string; shoot_id: string | null; kept: number });
}
const err = (e: { message: string } | null) => (e ? why(e.message) : null);
export async function tmAssign(ticket: string, person: string): Promise<[string | null, string | null]> {
  const { data, error } = await supabase.rpc('tm_assign', { ticket, person });
  return error ? [why(error.message), null] : [null, (data as string | null) ?? null];
}
export const tmUnassign = async (ticket: string) => err((await supabase.rpc('tm_unassign', { ticket })).error);
export async function tmRemove(ids: string[], reason: string | null, alsoEdit: boolean): Promise<{ id: string } | { error: string }> {
  const { data, error } = await supabase.rpc('tm_remove', { ids, reason, also_edit: alsoEdit });
  return error || !data ? { error: why(error?.message ?? '') } : { id: String(data) };
}
export const tmUndo = async (removal: string) => err((await supabase.rpc('tm_undo', { removal })).error);
export const tmRepost = async (ticket: string) => err((await supabase.rpc('tm_repost', { ticket })).error);
export const tmDismiss = async (item: 'proposal' | 'win', id: string, reason: string | null) =>
  err((await supabase.rpc('tm_dismiss', { item, id, reason })).error);

// ---------------------------------------------------------------- filters (pure, tested by the build)

export type Filter = 'open' | 'taken' | 'needs' | 'edits' | 'past' | 'cancelled';
export const FILTERS: [Filter, string][] = [['open', 'Open'], ['taken', 'Taken'], ['needs', 'Needs crew'], ['edits', 'Edits'], ['past', 'Past 7 days'], ['cancelled', 'Cancelled']];

const addDays = (d: string, n: number) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const whenOf = (r: TmRow) => (r.part === 'shoot' ? r.day : r.due ?? r.day);

/** Does this row belong under the filter? today = Central YYYY-MM-DD. */
export function inFilter(r: TmRow, f: Filter, today: string): boolean {
  const d = whenOf(r);
  const upcoming = !d || d >= today;
  switch (f) {
    case 'open': return r.status === 'open' && upcoming;
    case 'taken': return (r.status === 'grabbed' || r.status === 'in_progress') && upcoming;
    case 'needs': return r.part === 'shoot' && r.status === 'open' && !!r.day && r.day >= today && r.shoot_status === 'scheduled';
    case 'edits': return r.part !== 'shoot' && !['cancelled', 'done'].includes(r.status);
    case 'past': return !!d && d < today && d >= addDays(today, -7) && r.status !== 'cancelled';
    case 'cancelled': return r.status === 'cancelled';
  }
}

/** Search (client, title, place, who) and an optional date range. */
export function matches(r: TmRow, q: string, from: string, to: string): boolean {
  const d = whenOf(r);
  if (from && (!d || d < from)) return false;
  if (to && (!d || d > to)) return false;
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [r.client, r.job, r.place, r.person?.name].some((x) => (x ?? '').toLowerCase().includes(s));
}

/** Notion Type options (the Shoots database). The job's own Type is added when it isn't one of these. */
export const TYPES = ['Photo', 'Video', 'Photo + Video', 'Live stream', 'Headshots', 'Edit only'];
