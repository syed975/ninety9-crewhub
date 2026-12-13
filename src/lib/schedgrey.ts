// Schedule extras (0065): grey tickets (booking proposals not confirmed yet) and Needs crew rows on
// the owner's Schedule tab. One call per range (schedule_extras). Owner only for everything that
// writes; the partner sees grey tickets only with partner_money; crew never (the server says null).
import { supabase } from './supabase';

export interface Grey {
  id: string; source: string; app: string; client: string; who: string | null; day: string | null; start_time: string | null;
  place: string | null; kind: string | null; quote: string | null; confidence: 'CONFIRMED' | 'REQUEST' | null; created_at: string;
  lead_id: string | null; clash: string | null; no_crew: boolean; person_id: string | null; person: { name: string; color: string | null } | null;
}
export interface CrewAsk { id: string; title: string; agent: string; options: (string | { label: string })[] }
export interface NeedsCrew {
  shoot_id: string; ticket_id: string; title: string; day: string; time: string | null;
  suggest: { id: string; name: string; color: string | null }[]; asks: CrewAsk[];
}
export interface Extras { grey: Grey[]; crew: NeedsCrew[]; asks: CrewAsk[] }

/** null = not for this person, or didn't load. */
export async function scheduleExtras(from: string, to: string): Promise<Extras | null> {
  const { data, error } = await supabase.rpc('schedule_extras', { from_day: from, to_day: to });
  return error || !data ? null : (data as Extras);
}

const why = (m: string) => (/NOT_FOUND/.test(m) ? 'That one is gone. Pull down to refresh.' : /NO_PERSON/.test(m) ? 'Pick someone on the team.'
  : /OWNER_ONLY/.test(m) ? 'Only Zuhayr can do this.' : "That didn't go through. Try again.");

/** Assign a grey ticket (still unconfirmed) to anyone; null = unassign. */
export async function assignGrey(id: string, person: string | null): Promise<string | null> {
  const { error } = await supabase.rpc('booking_proposal_assign', { proposal: id, person });
  return error ? why(error.message) : null;
}

/** Fix date / time / place / type before confirming. */
export async function editGrey(id: string, v: { day: string | null; start: string | null; place: string | null; kind: string | null }): Promise<string | null> {
  const { error } = await supabase.rpc('booking_proposal_edit', { proposal: id, day: v.day, start_time: v.start, place: v.place, kind: v.kind });
  return error ? why(error.message) : null;
}

/** "Juvsionz" or { label: "Juvsionz" } → "Juvsionz". */
export const optLabel = (o: string | { label: string }) => (typeof o === 'string' ? o : o?.label ?? '');

// Remote → "N new on Schedule": open Schedule showing grey tickets only (read once).
let greyOnly = false;
export function askGreyOnly(): void { greyOnly = true; }
export function takeGreyOnly(): boolean { const g = greyOnly; greyOnly = false; return g; }
