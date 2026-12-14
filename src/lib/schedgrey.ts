// Schedule extras (0065): grey tickets (booking proposals not confirmed yet) and Needs crew rows on
// the owner's Schedule tab. One call per range (schedule_extras). Owner only for everything that
// writes; the partner sees grey tickets only with partner_money; crew never (the server says null).
import { supabase } from './supabase';

export interface Grey {
  id: string; source: string; app: string; client: string; who: string | null; day: string | null; start_time: string | null;
  place: string | null; kind: string | null; quote: string | null; confidence: 'CONFIRMED' | 'REQUEST' | null; created_at: string;
  lead_id: string | null; clash: string | null; no_crew: boolean; person_id: string | null; person: { name: string; color: string | null } | null;
  // F55 (0067): the type and its fields. won_by / price / deposit come for Zuhayr only (null otherwise).
  type?: GreyType; cadence?: Cadence | null; weekday?: number | null; deliverables?: string | null;
  meet_with?: string | null; minutes?: number | null; link?: string | null;
  won_by?: string | null; price?: number | null; deposit?: number | null;
}
export type GreyType = 'shoot' | 'edit' | 'retainer' | 'meeting';
export type Cadence = 'weekly' | 'biweekly' | 'monthly';
/** Zuhayr's meeting on the Schedule (no crew, no money). */
export interface Meeting { id: string; title: string; with: string | null; day: string; start_time: string; minutes: number; place: string | null; link: string | null }
/** A retainer cycle in the next 4 weeks with no shoot yet (light placeholder). */
export interface Planned { rule_id: string; title: string; day: string; start_time: string | null; cadence: Cadence; client: string | null; deliverables: string | null; made: boolean }
export interface CrewAsk { id: string; title: string; agent: string; options: (string | { label: string })[] }
export interface NeedsCrew {
  shoot_id: string; ticket_id: string; title: string; day: string; time: string | null;
  suggest: { id: string; name: string; color: string | null }[]; asks: CrewAsk[];
}
export interface Extras { grey: Grey[]; crew: NeedsCrew[]; asks: CrewAsk[]; meetings?: Meeting[]; planned?: Planned[] }

/** null = not for this person, or didn't load. */
export async function scheduleExtras(from: string, to: string): Promise<Extras | null> {
  const { data, error } = await supabase.rpc('schedule_extras', { from_day: from, to_day: to });
  return error || !data ? null : (data as Extras);
}

const why = (m: string) => (/NOT_FOUND/.test(m) ? 'That one is gone. Pull down to refresh.' : /NO_PERSON/.test(m) ? 'Pick someone on the team.'
  : /OWNER_ONLY/.test(m) ? 'Only Zuhayr can do this.' : /BAD_TIME/.test(m) ? 'Check the time.' : /NO_DATE/.test(m) ? 'Pick a date.'
  : /PAST_DATE/.test(m) ? 'That date has passed.' : /BAD_LINK/.test(m) ? 'The link must start with https://' : /BAD_LENGTH/.test(m) ? 'Length is 5 to 600 minutes.'
  : /BAD_HOURS/.test(m) ? 'Hours are 0.5 to 16.' : /BAD_CADENCE/.test(m) ? 'Pick how often and the day.' : /BAD_PRICE/.test(m) ? 'Check the monthly amount.'
  : "That didn't go through. Try again.");

/** Confirm a retainer: its recurring rule (F29 makes each cycle's shoot + tickets). Returns the line to show, or an error. */
export async function confirmRetainer(id: string, v: { cadence: Cadence; weekday: number; start: string | null; startDay: string | null;
  hours: number | null; deliverables: string | null; monthly: number | null }): Promise<{ text: string } | { error: string }> {
  const { data, error } = await supabase.rpc('booking_proposal_retainer', { proposal: id, cadence: v.cadence, weekday: v.weekday, start_time: v.start,
    start_day: v.startDay, hours: v.hours, deliverables: v.deliverables, monthly: v.monthly });
  return error || !data ? { error: why(error?.message ?? '') } : { text: String((data as { text: string }).text) };
}

/** Confirm a meeting: an owner-only Schedule entry with a reminder 1 h before. */
export async function confirmMeeting(id: string, v: { day: string; start: string; minutes: number; place: string | null; link: string | null }): Promise<string | null> {
  const { error } = await supabase.rpc('booking_proposal_meeting', { proposal: id, day: v.day, start_time: v.start, minutes: v.minutes, place: v.place, link: v.link });
  return error ? why(error.message) : null;
}

export async function cancelMeeting(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('owner_meeting_cancel', { meeting: id });
  return error ? why(error.message) : null;
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** "every 2 weeks on Tuesday" */
export function cadenceText(c: Cadence | null | undefined, weekday: number | null | undefined): string {
  return 'every ' + (c === 'biweekly' ? '2 weeks' : c === 'monthly' ? 'month' : 'week') + (weekday && weekday >= 1 && weekday <= 7 ? ' on ' + DAYS[weekday - 1] : '');
}
export const weekdayNames = DAYS;
/** "15:00" → "3 PM", "09:30" → "9:30 AM"; anything else as is. */
export function niceTime(t: string | null | undefined): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t ?? '');
  if (!m) return t ?? null;
  const hh = Number(m[1]);
  return `${hh % 12 || 12}${m[2] === '00' ? '' : ':' + m[2]} ${hh < 12 ? 'AM' : 'PM'}`;
}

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
