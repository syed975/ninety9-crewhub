// Booking intake (0025): read-only list of the Notion "Booking Intake" form, mirrored by the
// 5-minute notion-sync. Owner and partner read booking_intake; budgets, Deal Desk notes and
// contact details are in booking_intake_private, which RLS returns to the owner only.
// Nothing here writes to Notion or to the database.
import { supabase } from './supabase';
import { remember } from './offline';

export interface Intake {
  notion_id: string; client: string | null; business: string | null; service: string | null;
  day: string | null; start_time: string | null; end_time: string | null; location: string | null;
  status: string | null; deliverables: string[]; need_by: string | null; what_for: string | null;
  must_have: string | null; shoot_linked: boolean; submitted_at: string | null; notion_url: string | null;
}
export interface IntakePrivate {
  notion_id: string; budget: string | null; routed: string | null; email: string | null;
  phone: string | null; on_site_contact: string | null; anything_else: string | null;
}

/** null = couldn't load (and nothing saved). */
export async function intakes(): Promise<Intake[] | null> {
  const { data, error } = await supabase.from('booking_intake')
    .select('notion_id, client, business, service, day, start_time, end_time, location, status, deliverables, need_by, what_for, must_have, shoot_linked, submitted_at, notion_url')
    .order('submitted_at', { ascending: false, nullsFirst: false }).limit(200);
  return remember<Intake[] | null>('booking_intake', error ? null : (data as Intake[]) ?? [], null);
}

/** Owner only (RLS gives the partner nothing). Keyed by notion_id. */
export async function intakePrivate(): Promise<Map<string, IntakePrivate>> {
  const { data, error } = await supabase.from('booking_intake_private')
    .select('notion_id, budget, routed, email, phone, on_site_contact, anything_else');
  const rows = await remember<IntakePrivate[]>('booking_intake_private', error ? null : (data as IntakePrivate[]) ?? [], []);
  return new Map(rows.map((r) => [r.notion_id, r]));
}
