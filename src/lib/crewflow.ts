// Crew flow (0044): availability presets and saves, Zuhayr's assign picker, the Who's free
// week, Got it on an assigned part, and the crew's Home extras (crew_flow()).
//
// The pure helpers (presets, block states, labels) are in availgrid.ts, re-exported here.
import { supabase } from './supabase';
import { remember } from './offline';

export * from './availgrid';
import type { DayAvail, FreeState, Mode, Slots } from './availgrid';

// ---------------------------------------------------------------- availability reads and writes

/** My days from `from` to `to` (inclusive). null = didn't load and nothing saved here. */
export async function loadAvail(personId: string, from: string, to: string): Promise<Record<string, DayAvail> | null> {
  const { data, error } = await supabase.from('availability').select('day, slots, mode').eq('person_id', personId).gte('day', from).lte('day', to);
  const out: Record<string, DayAvail> = {};
  for (const r of data ?? []) out[r.day as string] = { slots: (r.slots as Slots) ?? {}, mode: r.mode === 'edit' ? 'edit' : 'shoot' };
  return remember<Record<string, DayAvail> | null>(`avail2:${personId}:${from}`, error ? null : out, null);
}

/** Save the changed days in one call (own rows only, RLS). A cleared day is saved as {}. */
export async function saveAvail(personId: string, days: Record<string, DayAvail>): Promise<string | null> {
  const rows = Object.entries(days).map(([day, a]) => ({ person_id: personId, day, slots: a.slots, mode: a.mode }));
  if (!rows.length) return null;
  const { error } = await supabase.from('availability').upsert(rows);
  return error ? (navigator.onLine ? error.message : 'No signal. Your changes are still here, tap Save again when you have signal.') : null;
}

// ---------------------------------------------------------------- picker, week, Got it

export interface PickRow {
  person_id: string; name: string; color: string | null; role: string; fit: boolean; free: FreeState;
  hours: number[]; clash: string | null; week_jobs: number; offered: boolean;
}

/** Owner/partner: who could take this part, best fit first (server sorts). null = failed. */
export async function assignPicker(ticket: string): Promise<PickRow[] | null> {
  const { data, error } = await supabase.rpc('assign_picker', { ticket });
  return error ? null : ((data as PickRow[]) ?? []);
}

export interface WeekCell { person_id: string; name: string; color: string | null; role: string; fit_shoot: boolean; day: string; free: number[]; busy: number[]; mode: Mode; booked: { shoot_id: string; title: string; start_time: string | null }[] }

export async function teamWeek(from: string): Promise<WeekCell[] | null> {
  const { data, error } = await supabase.rpc('team_week', { from_day: from });
  return remember<WeekCell[] | null>(`team_week:${from}`, error ? null : ((data as WeekCell[]) ?? []), null);
}

/** Got it on a part Zuhayr assigned. */
export async function ackTicket(ticket: string): Promise<string | null> {
  const { error } = await supabase.rpc('ack_ticket', { ticket });
  if (!error) return null;
  return /NOT_YOURS/.test(error.message) ? "That isn't yours any more." : error.message;
}

// ---------------------------------------------------------------- crew_flow() (Home)

export interface FAssigned { ticket_id: string; group_id: string; shoot_id: string | null; part: string; title: string; day: string | null; due: string | null; start_time: string | null; place: string | null; by: string | null; at: string | null }
export interface FUpload { ticket_id: string; shoot_id: string; title: string; day: string; raw_url: string | null; hours: number; logged: boolean }
export interface FDayOf { shoot_id: string; day: string; parking: string | null; gear: string[]; confirmed: boolean; call_key: string }
export interface CrewFlow { v: number; assigned: FAssigned[]; uploads: FUpload[]; dayof?: FDayOf }

/** The caller's Home extras. null for the owner, or when the call fails (Home still draws). */
export async function crewFlow(): Promise<CrewFlow | null> {
  const { data, error } = await supabase.rpc('crew_flow');
  return error ? null : ((data as CrewFlow | null) ?? null);
}
