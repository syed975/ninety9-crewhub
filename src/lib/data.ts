// All reads and writes the screens use, in one place. Every call goes through RLS:
// the database decides what each person may see or change, these helpers just ask.
// Crew never touch tickets directly; they grab/release/finish through RPC functions.
import { supabase } from './supabase';
import { remember } from './offline';
import { forgetFrame, once } from './frame';

export type Part = 'shoot' | 'edit' | 'design';
export type TicketStatus = 'open' | 'grabbed' | 'in_progress' | 'done' | 'cancelled';

export interface Ticket {
  id: string; group_id: string; shoot_id: string | null; client_id: string | null;
  part: Part; kind: string | null; title: string; note: string | null;
  day: string | null; due: string | null; start_time: string | null; end_time: string | null;
  place: string | null; est_hours: number; status: TicketStatus; person_id: string | null;
  is_test: boolean; clients?: { name: string; private?: boolean } | null;
  /** 0016: false for an open job that's past or undated (same rule as Slack's postable()). */
  is_current?: boolean;
  /** 0036: when the holder tapped Done uploading. */
  uploaded_at?: string | null;
  /** 0044: Zuhayr assigned it (who, when) and when the holder tapped Got it. */
  assigned_by?: string | null; assigned_at?: string | null; seen_at?: string | null;
}
export interface Edit {
  id: string; ticket_id: string | null; project: string; client_name: string | null;
  due: string | null; note: string | null; status: string; priority: number; mega_link: string | null;
}
export interface HoursRow { id: string; date: string; hours: number; note: string | null; ticket_id: string | null }
export interface PaySummary { hours_total: number; est_pay: number; paid: number; approved: number; pending: number; rate: number | null }
export interface TeamRow { ticket_id: string; group_id: string; title: string; client: string | null; part: Part; kind: string | null; day: string | null; due: string | null; status: string; person: string | null }
export interface Profile {
  person_id: string; legal_name: string | null; phone: string | null; contact_email: string | null;
  ec_name: string | null; ec_phone: string | null; roles: string[]; shirt: string | null;
  slack_handle: string | null; rules_ok: boolean; step: number;
}

// Turn a Supabase error into a short message for the screen.
function fail(error: { message: string } | null): string | null {
  if (!error) return null;
  if (/TICKET_TAKEN/.test(error.message)) return 'Someone grabbed that one first.';
  if (/NOT_YOURS/.test(error.message)) return "That ticket isn't yours.";
  return error.message;
}

export const today = () => new Date().toISOString().slice(0, 10);
export const monthStart = () => today().slice(0, 8) + '01';

// ---------------------------------------------------------------- tickets

// Crew get open tickets + their own (RLS); owner/partner get everything.
export async function listTickets(): Promise<Ticket[]> {
  const { data, error } = await supabase
    .from('tickets')
    .select('*, clients(name, private), is_current')
    .neq('status', 'cancelled')
    .is('archived_at', null) // off the board (ticket restart, 0087)
    .order('day', { ascending: true, nullsFirst: false });
  return remember('tickets', error ? null : (data as Ticket[]) ?? [], []);
}

// Open and current: what crew can grab. Missing is_current (old offline copy) counts as current.
export const isOpenNow = (t: Ticket) => t.status === 'open' && t.is_current !== false;

// Owner: cancel a job's open parts (same as Notion "Cancel ticket": status, never a delete).
export async function cancelJob(groupId: string): Promise<string | null> {
  const { error } = await supabase.from('tickets').update({ status: 'cancelled' }).eq('group_id', groupId).eq('status', 'open');
  return fail(error);
}

export async function grabTicket(id: string, withEdit: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('grab_ticket', { ticket: id, with_edit: withEdit });
  return fail(error);
}

export async function releaseTicket(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('release_ticket', { ticket: id });
  return fail(error);
}

export async function setTicketStatus(id: string, status: 'in_progress' | 'done'): Promise<string | null> {
  const { error } = await supabase.rpc('set_my_ticket_status', { ticket: id, new_status: status });
  return fail(error);
}

export async function teamBoard(): Promise<TeamRow[]> {
  const { data, error } = await supabase.rpc('team_board');
  return remember('team_board', error ? null : (data as TeamRow[]) ?? [], []);
}

// Owner ticket form: one job becomes one row per part (shoot, and edit/design if any).
export interface NewJob {
  service: 'video' | 'photo' | 'both' | 'design' | 'edit';
  title: string; client: string; note: string;
  day: string; start: string; end: string; place: string; hours: number;
  withEdit: boolean; due: string; editHours: number; isTest: boolean;
}

export async function postJob(j: NewJob): Promise<string | null> {
  const clientId = await clientIdFor(j.client);
  const group = crypto.randomUUID();
  const base: Record<string, unknown> = { group_id: group, client_id: clientId, note: j.note || null, is_test: j.isTest };
  const kind = { video: 'Video', photo: 'Photo', both: 'Photo + video' }[j.service as 'video'];
  const rows: Record<string, unknown>[] = [];
  if (kind) {
    // A shoots row gives RSVPs, the shot list and reviews something to hang on.
    // Owner only (RLS); if it fails the tickets still go up without it.
    const { data: shoot } = await supabase.from('shoots').insert({ client_id: clientId, title: j.title, kind,
      day: j.day || null, start_time: j.start || null, end_time: j.end || null, place: j.place || null })
      .select('id').single();
    Object.assign(base, { shoot_id: (shoot?.id as string) ?? null });
    rows.push({ ...base, part: 'shoot', kind, title: j.title, day: j.day || null, start_time: j.start || null,
      end_time: j.end || null, place: j.place || null, est_hours: j.hours || 0 });
    if (j.withEdit) rows.push({ ...base, part: 'edit', kind: kind + ' editing', title: j.title + ' – edit',
      day: j.day || null, due: j.due || null, est_hours: j.editHours || 0 });
  } else {
    const design = j.service === 'design';
    rows.push({ ...base, part: design ? 'design' : 'edit', kind: design ? 'Graphic design' : 'Editing',
      title: j.title, due: j.due || null, est_hours: j.editHours || 0 });
  }
  const { error } = await supabase.from('tickets').insert(rows);
  return fail(error);
}

// Find a client by name or add it (names only; prices never live here).
async function clientIdFor(name: string): Promise<string | null> {
  const n = name.trim();
  if (!n) return null;
  const { data } = await supabase.from('clients').select('id').ilike('name', n).limit(1);
  if (data && data[0]) return data[0].id as string;
  const { data: made } = await supabase.from('clients').insert({ name: n }).select('id').single();
  return (made?.id as string) ?? null;
}

export async function clientNames(): Promise<string[]> {
  const { data, error } = await supabase.from('clients').select('name').order('name');
  return remember('clients', error ? null : (data ?? []).map((c) => c.name as string), []);
}

// ---------------------------------------------------------------- edits

export async function myEdits(personId: string): Promise<Edit[]> {
  const { data, error } = await supabase.from('edits').select('*').eq('person_id', personId).order('priority');
  return remember(`edits:${personId}`, error ? null : (data as Edit[]) ?? [], []);
}

// ---------------------------------------------------------------- availability

export async function myAvailability(personId: string, from: string): Promise<Record<string, Record<string, string>>> {
  const { data, error } = await supabase.from('availability').select('day, slots').eq('person_id', personId).gte('day', from);
  const out: Record<string, Record<string, string>> = {};
  for (const r of data ?? []) out[r.day as string] = (r.slots as Record<string, string>) ?? {};
  return remember(`avail:${personId}:${from}`, error ? null : out, {});
}

// ---------------------------------------------------------------- hours and pay

export async function myHours(personId: string, from: string): Promise<HoursRow[]> {
  const { data, error } = await supabase.from('hours').select('id, date, hours, note, ticket_id')
    .eq('person_id', personId).gte('date', from).order('date', { ascending: false });
  return remember(`hours:${personId}:${from}`, error ? null : (data as HoursRow[]) ?? [], []);
}

export async function logHours(personId: string, date: string, hours: number, note: string, ticketId: string | null): Promise<string | null> {
  const { error } = await supabase.from('hours').insert({ person_id: personId, date, hours, note: note || null, ticket_id: ticketId });
  return fail(error);
}

export async function deleteHours(id: string): Promise<string | null> {
  const { error } = await supabase.from('hours').delete().eq('id', id);
  return fail(error);
}

// Only ever the caller's own totals (security definer function, see 0005).
export async function myPay(month = monthStart()): Promise<PaySummary | null> {
  const { data, error } = await supabase.rpc('my_pay_summary', { month });
  const row = Array.isArray(data) ? data[0] : data;
  return remember<PaySummary | null>(`pay:${month}`, error ? null : (row as PaySummary) ?? null, null);
}

// ---------------------------------------------------------------- profile, requests, board

export async function myProfile(personId: string): Promise<Profile | null> {
  const { data, error } = await supabase.from('profiles').select('*').eq('person_id', personId).maybeSingle();
  return remember<Profile | null>(`profile:${personId}`, error ? null : (data as Profile) ?? null, null);
}

/** myProfile() shared by the shell and the theme for one app load (F49, frame.ts). */
export const frameProfile = (personId: string) => once('profile:' + personId, () => myProfile(personId));

export async function saveProfile(personId: string, patch: Partial<Profile>): Promise<string | null> {
  forgetFrame('profile:' + personId);
  const { error } = await supabase.from('profiles').upsert({ person_id: personId, ...patch });
  return fail(error);
}

export async function finishSetup(): Promise<string | null> {
  const { error } = await supabase.rpc('finish_setup');
  return fail(error);
}

export async function setupDone(personId: string): Promise<boolean> {
  const { data, error } = await supabase.from('people').select('setup_done').eq('id', personId).maybeSingle();
  // Offline: assume the saved answer (default true) so nobody gets sent back to setup without signal.
  return remember(`setup:${personId}`, error ? null : Boolean(data?.setup_done), true);
}

export async function addNeed(personId: string, kind: string, body: string): Promise<string | null> {
  const { error } = await supabase.from('needs').insert({ person_id: personId, kind, body });
  return fail(error);
}

export async function myNeeds(personId: string): Promise<{ id: string; kind: string; body: string; status: string; reply: string | null; created_at: string }[]> {
  const { data, error } = await supabase.from('needs').select('id, kind, body, status, reply, created_at').eq('person_id', personId)
    .order('created_at', { ascending: false }).limit(10);
  return remember(`needs:${personId}`, error ? null : data ?? [], []);
}

export async function postBoard(personId: string, body: string, pinned = false): Promise<string | null> {
  const { error } = await supabase.from('board').insert({ author_id: personId, body, pinned });
  return fail(error);
}

// ---------------------------------------------------------------- owner

export async function settings(): Promise<{ show_test_tickets: boolean; partner_money: boolean; slack_invite_url: string | null } | null> {
  const { data } = await supabase.from('settings').select('show_test_tickets, partner_money, slack_invite_url').eq('id', 1).maybeSingle();
  return data ?? null;
}

export async function setShowTests(on: boolean): Promise<string | null> {
  const { error } = await supabase.from('settings').update({ show_test_tickets: on }).eq('id', 1);
  return fail(error);
}

export async function crewList(): Promise<{ id: string; name: string; role: string; active: boolean; last_seen_at: string | null }[]> {
  const { data } = await supabase.from('people').select('id, name, role, active, last_seen_at').order('name');
  return data ?? [];
}

export async function openNeeds(): Promise<{ id: string; kind: string; body: string; people: { name: string } | null }[]> {
  const { data } = await supabase.from('needs').select('id, kind, body, people!person_id(name)').eq('status', 'open')
    .order('created_at', { ascending: false });
  return (data as unknown as { id: string; kind: string; body: string; people: { name: string } | null }[]) ?? [];
}

// ---------------------------------------------------------------- live updates

// Call cb whenever any of these tables change (RLS applies to what's delivered).
// Returns an unsubscribe function.
export function onChanges(tables: string[], cb: () => void): () => void {
  // Unique name per call: two quick redraws (sign-in events) would otherwise get the same,
  // already-subscribed channel back from supabase-js, and adding listeners to it throws.
  // F69: while the app is in the background nothing is fetched; one catch-up call when it's back.
  let missed = false;
  const fire = () => { if (document.visibilityState === 'hidden') missed = true; else cb(); };
  const back = () => { if (missed && document.visibilityState === 'visible') { missed = false; cb(); } };
  document.addEventListener('visibilitychange', back);
  const ch = supabase.channel('crewhub-' + tables.join('-') + '-' + Math.random().toString(36).slice(2, 8));
  for (const t of tables) ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, fire);
  ch.subscribe();
  return () => { document.removeEventListener('visibilitychange', back); void supabase.removeChannel(ch); };
}
