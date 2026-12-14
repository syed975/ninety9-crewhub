// Owner-only reads and writes: people, pay, audit log. RLS enforces owner-only on every
// one of these (partner can read pay only when settings.partner_money is on; crew never).
import { supabase } from './supabase';

export type Role = 'owner' | 'partner' | 'crew';
export type PayStatus = 'pending' | 'approved' | 'paid' | 'footage';

export interface PersonRow {
  id: string; name: string; email: string | null; phone: string | null; role: Role;
  active: boolean; setup_done: boolean; last_seen_at: string | null; auth_user_id: string | null;
  slack_id: string | null;
  // 0018: link to the brain's crew.json row and the Notion crew tags that mean this person.
  brain_key: string | null; notion_aliases: string[];
}
export interface PayLine {
  id: string; person_id: string; date: string; hours: number; note: string | null;
  status: PayStatus; rate_at_time: number | null; paid_at: string | null;
}
export interface RateRow { person_id: string; hourly_rate: number; from_date: string }
export interface AuditRow {
  id: number; at: string; actor_id: string | null; table_name: string; row_id: string | null;
  action: 'INSERT' | 'UPDATE' | 'DELETE'; before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}

const fail = (e: { message: string } | null) => (e ? e.message : null);

// ---------------------------------------------------------------- people

export async function listPeople(): Promise<PersonRow[]> {
  const { data, error } = await supabase.from('people')
    .select('id, name, email, phone, role, active, setup_done, last_seen_at, auth_user_id, slack_id, brain_key, notion_aliases').order('name');
  if (!error) return (data as PersonRow[]) ?? [];
  // Before 0018 has run (preview on staging, or the minutes after a merge) the new columns
  // don't exist yet: read without them so every screen keeps working.
  const { data: old } = await supabase.from('people')
    .select('id, name, email, phone, role, active, setup_done, last_seen_at, auth_user_id, slack_id').order('name');
  return ((old as Omit<PersonRow, 'brain_key' | 'notion_aliases'>[]) ?? []).map((p) => ({ ...p, brain_key: null, notion_aliases: [] }));
}

// Add someone to the people list. With an email or phone they sign in and are linked
// straight away (Google or an email link, no password). With a name only, they sign up,
// pick their name on "Who are you?", and Zuhayr approves it in Crew hub (0012).
export async function invitePerson(name: string, contact: string, role: Exclude<Role, 'owner'>): Promise<string | null> {
  const c = contact.trim();
  const isEmail = c.includes('@');
  const row = { name: name.trim(), role, email: isEmail ? c.toLowerCase() : null, phone: c && !isEmail ? c : null };
  const { data, error } = await supabase.from('people').insert(row).select('id').single();
  if (error) return /duplicate|unique/i.test(error.message) ? 'That email or phone is already on the list.' : error.message;
  if (!c) return null;
  const { error: e2 } = await supabase.from('invites').insert({ person_id: data.id, channel: isEmail ? 'email' : 'phone' });
  return fail(e2);
}

export async function updatePerson(id: string, patch: Partial<Pick<PersonRow, 'active' | 'role' | 'name' | 'slack_id' | 'brain_key' | 'notion_aliases'>> & { skills?: string[]; color?: string }): Promise<string | null> {
  const { error } = await supabase.from('people').update(patch).eq('id', id);
  return fail(error);
}

// ---------------------------------------------------------------- pay

// Hours from a start date, with their pay status (no row in hours_pay = pending).
export async function payLines(from: string): Promise<PayLine[]> {
  const { data } = await supabase.from('hours')
    .select('id, person_id, date, hours, note, hours_pay(status, rate_at_time, paid_at)')
    .gte('date', from).order('date', { ascending: false });
  type Raw = Omit<PayLine, 'status' | 'rate_at_time' | 'paid_at'> & { hours_pay: { status: PayStatus; rate_at_time: number | null; paid_at: string | null } | null };
  return ((data as unknown as Raw[]) ?? []).map((r) => ({
    id: r.id, person_id: r.person_id, date: r.date, hours: Number(r.hours), note: r.note,
    status: r.hours_pay?.status ?? 'pending', rate_at_time: r.hours_pay?.rate_at_time ?? null, paid_at: r.hours_pay?.paid_at ?? null,
  }));
}

export async function rates(): Promise<RateRow[]> {
  const { data } = await supabase.from('pay_rates').select('person_id, hourly_rate, from_date').order('from_date', { ascending: false });
  return (data as RateRow[]) ?? [];
}

// Default rate for new crew (0016, pay_settings). Money: owner (partner with partner_money).
// Null when not set or not allowed. Approving a crew name claim adds a rate at this amount.
export async function defaultRate(): Promise<number | null> {
  const { data } = await supabase.from('pay_settings').select('default_rate').eq('id', 1).maybeSingle();
  return data?.default_rate == null ? null : Number(data.default_rate);
}

// Owner only (RLS). null clears it.
export async function setDefaultRate(rate: number | null): Promise<string | null> {
  const { error } = await supabase.from('pay_settings').update({ default_rate: rate }).eq('id', 1);
  return error ? error.message : null;
}

// The rate that applied on a date: newest rate starting on or before it.
export function rateOn(all: RateRow[], personId: string, date: string): number | null {
  const r = all.find((x) => x.person_id === personId && x.from_date <= date);
  return r ? Number(r.hourly_rate) : null;
}

export async function setRate(personId: string, hourly: number, fromDate: string): Promise<string | null> {
  const { error } = await supabase.from('pay_rates')
    .upsert({ person_id: personId, hourly_rate: hourly, from_date: fromDate }, { onConflict: 'person_id,from_date' });
  return fail(error);
}

// Approve / mark paid / needs footage. Locks in the rate at that moment.
export async function setPayStatus(lines: PayLine[], status: PayStatus, all: RateRow[]): Promise<string | null> {
  if (!lines.length) return null;
  const now = new Date().toISOString();
  const rows = lines.map((l) => ({
    hours_id: l.id, status,
    rate_at_time: l.rate_at_time ?? rateOn(all, l.person_id, l.date),
    paid_at: status === 'paid' ? now : null,
  }));
  const { error } = await supabase.from('hours_pay').upsert(rows, { onConflict: 'hours_id' });
  return fail(error);
}

// ---------------------------------------------------------------- audit log

export async function auditLog(limit = 200): Promise<AuditRow[]> {
  const { data } = await supabase.from('audit_log').select('*').order('at', { ascending: false }).limit(limit);
  return (data as AuditRow[]) ?? [];
}
