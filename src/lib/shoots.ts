// Reads and writes for shoot pages, the Schedule screen and offers (0020). Every call goes
// through RLS or a security definer function that shapes the answer for who's asking:
// crew get private clients by job type only, first names, no phone numbers, no prices.
import { supabase } from './supabase';
import { remember } from './offline';
import { runOrQueue } from './outbox';

export interface CrewOn {
  person_id: string; name: string; color: string | null; parts: string[]; kinds: string[]; status: string;
  phone: string | null; rsvp: string | null; checked_in_at: string | null;
}
export interface OpenSlot { ticket_id: string; part: string; kind: string | null; est_hours: number; group_id: string }
export interface OfferLite { id: string; ticket_id: string; person_id: string; name: string; status: string; expires_at: string }
export interface Comment { id: string; person_id: string; name: string; color: string | null; body: string; at: string }
export interface ShootPage {
  id: string; title: string; kind: string | null; day: string | null; start_time: string | null; end_time: string | null;
  call_time: string | null; status: string; est_hours: number; place: string | null; client: string | null; private: boolean;
  notes: string | null; on_shoot: boolean; lead: boolean; me: string; is_today: boolean; starts_at: string | null;
  crew: CrewOn[]; open: OpenSlot[]; gear: { name: string; holder: string; note: string | null }[];
  delivery: string[]; comments: Comment[]; offers: OfferLite[];
}
export interface SchedShoot {
  shoot_id: string; day: string; start_time: string | null; end_time: string | null; call_time: string | null;
  title: string; kind: string | null; place: string | null; status: string; mine: boolean; open_slots: number;
  crew: { id: string; name: string; color: string | null }[];
}
export interface FreeRow { person_id: string; name: string; color: string | null; free: number[]; busy: number[]; booked: string[] }
export interface MyOffer {
  offer_id: string; ticket_id: string; shoot_id: string | null; title: string; part: string; kind: string | null;
  day: string | null; start_time: string | null; place: string | null; expires_at: string; offered_by: string | null;
}

// Short messages for the errors the functions raise.
function fail(error: { message: string } | null): string | null {
  if (!error) return null;
  const m = error.message;
  if (/TICKET_TAKEN/.test(m)) return 'Someone else has that one now.';
  if (/NOT_TODAY/.test(m)) return 'Check in on the day of the shoot.';
  if (/NOT_YOURS/.test(m)) return "That isn't yours.";
  if (/SHOOT_ON_HOLD/.test(m)) return 'This shoot is still quoted. Confirm it in Notion first.';
  if (/SHOOT_STARTED/.test(m)) return 'This shoot has already started.';
  if (/NO_DATE/.test(m)) return 'Give the shoot a date first.';
  if (/NOT_ALLOWED/.test(m)) return 'Only Zuhayr or Huzaifa can do that.';
  return m;
}

/** null = can't see it (or offline with nothing saved). */
export async function shootPage(id: string): Promise<ShootPage | null> {
  const { data, error } = await supabase.rpc('shoot_page', { shoot: id });
  return remember<ShootPage | null>(`shoot:${id}`, error ? null : (data as ShootPage | null), null);
}

export async function scheduleShoots(from: string, to: string): Promise<SchedShoot[] | null> {
  const { data, error } = await supabase.rpc('schedule_shoots', { from_day: from, to_day: to });
  return remember<SchedShoot[] | null>(`schedule:${from}:${to}`, error ? null : (data as SchedShoot[]) ?? [], null);
}

export async function whoIsFree(day: string): Promise<FreeRow[]> {
  const { data, error } = await supabase.rpc('who_is_free', { on_day: day });
  return remember(`free:${day}`, error ? null : (data as FreeRow[]) ?? [], []);
}

/** One person on one shoot (0029). Owner/partner only. person_id null = nobody on it yet. */
export interface LaneRow {
  shoot_id: string; person_id: string | null; name: string | null; color: string | null; day: string;
  start_time: string | null; end_time: string | null; starts_at: string | null; ends_at: string | null; timed: boolean;
  title: string; kind: string | null; place: string | null; status: string; est_hours: number; clash: boolean;
}

export async function scheduleLanes(from: string, to: string): Promise<LaneRow[] | null> {
  const { data, error } = await supabase.rpc('schedule_lanes', { from_day: from, to_day: to });
  return remember<LaneRow[] | null>(`lanes:${from}:${to}`, error ? null : (data as LaneRow[]) ?? [], null);
}

export async function myOffers(): Promise<MyOffer[]> {
  const { data, error } = await supabase.rpc('my_offers');
  return remember('my_offers', error ? null : (data as MyOffer[]) ?? [], []);
}

export async function offerTicket(ticket: string, person: string): Promise<string | null> {
  const { error } = await supabase.rpc('offer_ticket', { ticket, person });
  return fail(error);
}

/** Returns [error, result]: result is 'accepted', 'declined' or 'expired'. */
export async function respondOffer(offer: string, accept: boolean): Promise<[string | null, string | null]> {
  const { data, error } = await supabase.rpc('respond_offer', { offer, accept });
  return [fail(error), (data as string) ?? null];
}

export async function withdrawOffer(offer: string): Promise<string | null> {
  const { error } = await supabase.rpc('withdraw_offer', { offer });
  return fail(error);
}

/** What the shoot page adds (0031): parking, Got it state, who has confirmed (owner/partner). */
export interface ShootExtras {
  parking: string | null; call_key: string; must_confirm: boolean; confirmed_at: string | null; call_changed: boolean;
  confirms: { person_id: string; name: string; ok: boolean; at: string | null }[];
}

export async function shootExtras(id: string): Promise<ShootExtras | null> {
  const { data, error } = await supabase.rpc('shoot_extras', { shoot: id });
  return remember<ShootExtras | null>(`shoot_x:${id}`, error ? null : (data as ShootExtras | null), null);
}

/** Field taps that work offline (lib/outbox.ts). queued: saved on the phone, sent later. */
export interface FieldResult { error: string | null; queued: boolean }

/** "I'm here", with the tap time (check_in_at, 0031). */
export async function checkIn(person: string, shoot: string): Promise<FieldResult> {
  const r = await runOrQueue('check_in', person, { shoot });
  return { error: fail(r.error), queued: r.queued };
}

/** Got it on the call time. seen: the call key on screen, so a late send can't confirm a newer time. */
export async function confirmCall(person: string, shoot: string, seen: string): Promise<FieldResult> {
  const r = await runOrQueue('confirm', person, { shoot, seen });
  return { error: fail(r.error), queued: r.queued };
}

export async function setParking(shoot: string, parking: string): Promise<string | null> {
  const { error } = await supabase.rpc('set_shoot_parking', { shoot, parking });
  return fail(error);
}

export async function setShootInfo(shoot: string, callTime: string, notes: string): Promise<string | null> {
  const { error } = await supabase.rpc('set_shoot_info', { shoot, call_time: callTime, notes });
  return fail(error);
}

export async function addComment(shootId: string, personId: string, body: string): Promise<string | null> {
  const { error } = await supabase.from('shoot_comments').insert({ shoot_id: shootId, person_id: personId, body: body.trim() });
  return fail(error);
}

export async function deleteComment(id: string): Promise<string | null> {
  const { error } = await supabase.from('shoot_comments').delete().eq('id', id);
  return fail(error);
}

// ---------------------------------------------------------------- formatting

/** "Sat, Dec 12" */
export const longDay = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function addDays(d: string, n: number): string { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return isoDay(x); }
/** Today in Central time (the team's clock), YYYY-MM-DD. */
export const centralToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());

/** Hours 8..22 → "9a–1p, 3p–5p" (runs of consecutive hours). */
export function hourRuns(hours: number[]): string {
  const lbl = (x: number) => (x % 12 || 12) + (x < 12 ? 'a' : 'p');
  const out: string[] = [];
  const s = [...hours].sort((a, b) => a - b);
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(`${lbl(s[i])}–${lbl(s[j] + 1)}`);
    i = j;
  }
  return out.join(', ');
}

export const partName = (part: string, kind: string | null) =>
  part === 'shoot' ? (kind ? kind + ' shoot' : 'Shoot') : part === 'design' ? 'Design' : kind && !/^edit/i.test(kind) ? kind : 'Edit';
