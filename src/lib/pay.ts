// Time and pay (0022): clock in/out, weekly timesheet, pay statements, payroll.
// Crew reads go through security definer functions that only return the caller's own rows
// (my_week, my_pay_statements). Payroll tables are owner-only (partner reads with
// partner_money); RLS enforces all of it, these helpers just ask.
import { supabase } from './supabase';
import { remember } from './offline';
import { clockWithQueue, runOrQueue } from './outbox';

export type HourStatus = 'pending' | 'approved' | 'paid' | 'footage';

export interface Clock { id: string; ticket_id: string | null; started_at: string; note: string | null; pending?: boolean }
export interface WeekRow { id: string; date: string; hours: number; note: string | null; ticket_id: string | null; status: HourStatus; rate: number; est_pay: number }
export interface Statement { period_id: string; start_date: string; end_date: string; hours: number; amount: number; status: 'paid' | 'unpaid'; paid_at: string | null }
export interface Period { id: string; start_date: string; end_date: string; status: 'open' | 'closed' | 'paid'; closed_at: string | null; paid_at: string | null; note: string | null }
export interface Line { id: string; period_id: string; person_id: string; hours: number; rate: number; amount: number; status: 'unpaid' | 'paid'; paid_at: string | null }
export interface Preview { person_id: string; approved_hours: number; amount: number; pending_hours: number }

// Plain messages for the codes the 0022 functions raise.
const CODES: [RegExp, string][] = [
  [/ALREADY_CLOCKED_IN/, 'You are already clocked in.'],
  [/NOT_CLOCKED_IN/, 'You are not clocked in.'],
  [/NOT_YOURS/, "That job isn't yours."],
  [/PERIOD_OVERLAP/, 'That overlaps another pay period.'],
  [/PERIOD_LOCKED/, 'Those hours are in a closed pay period.'],
  [/PERIOD_PAID/, 'Someone in this period is already paid. It can’t be reopened.'],
  [/PERIOD_(OPEN|NOT_OPEN|NOT_CLOSED|GONE)/, 'That period changed. Pull down to refresh.'],
  [/NOT_ALLOWED|permission denied|row-level security/i, 'Only Zuhayr can do that.'],
];
export function fail(error: { message: string } | null): string | null {
  if (!error) return null;
  return CODES.find(([re]) => re.test(error.message))?.[1] ?? error.message;
}

const num = <T>(rows: T[], keys: (keyof T)[]) => rows.map((r) => {
  const o = { ...r };
  for (const k of keys) (o as Record<keyof T, unknown>)[k] = Number(r[k]);
  return o;
});

// ---------------------------------------------------------------- dates (Central, like the server)

/** Today in Dallas time (YYYY-MM-DD). Hours and shoot days are Central dates. */
export function centralToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function addDays(d: string, n: number): string {
  const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10);
}
/** Monday of the week a date is in. */
export function mondayOf(d: string): string {
  const x = new Date(d + 'T12:00:00Z');
  return addDays(d, -((x.getUTCDay() + 6) % 7));
}
/** "Dec 1 – Dec 7" */
export function range(a: string, b: string): string {
  const f = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${f(a)} – ${f(b)}`;
}

// ---------------------------------------------------------------- clock (crew)

/** Your running clock, or null. undefined = couldn't load and nothing saved. A clock in or
 * out still waiting in the offline queue (outbox.ts) is applied on top, marked pending. */
export async function myClock(personId: string): Promise<Clock | null | undefined> {
  const { data, error } = await supabase.from('time_clock').select('id, ticket_id, started_at, note')
    .eq('person_id', personId).is('ended_at', null).maybeSingle();
  // Wrapped in {c} because remember() reads a bare null as "the request failed".
  const got = await remember<{ c: Clock | null } | null>(`clock:${personId}`, error ? null : { c: (data as Clock) ?? null }, null);
  return got ? clockWithQueue(got.c, personId) : undefined;
}

/** Clock in and out work offline: queued: true means saved on the phone, sent later (0031). */
export interface ClockResult { error: string | null; queued: boolean; hours: number }

export async function clockIn(personId: string, ticketId: string | null, note = ''): Promise<ClockResult> {
  const r = await runOrQueue('clock_in', personId, { ticket: ticketId, note: note || null });
  return { error: fail(r.error), queued: r.queued, hours: 0 };
}

/** hours 0 = under 8 minutes, nothing logged (or not known yet when queued). */
export async function clockOut(personId: string, note = ''): Promise<ClockResult> {
  const r = await runOrQueue('clock_out', personId, { note: note || null });
  if (r.error || r.queued || !r.data) return { error: fail(r.error), queued: r.queued, hours: 0 };
  const { data: row } = await supabase.from('hours').select('hours').eq('id', r.data as string).maybeSingle();
  return { error: null, queued: false, hours: Number(row?.hours ?? 0) };
}

export async function clockCancel(): Promise<string | null> {
  const { error } = await supabase.rpc('clock_cancel');
  return fail(error);
}

/** Rounded the same way clock_out does: nearest 15 minutes. */
export const roundedHours = (ms: number) => Math.min(Math.round(ms / 900000) * 0.25, 24);

// ---------------------------------------------------------------- timesheet + statements (own rows)

/** null = couldn't load (and nothing saved on this phone). */
export async function myWeek(weekStart: string): Promise<WeekRow[] | null> {
  const { data, error } = await supabase.rpc('my_week', { week_start: weekStart });
  const rows = error ? null : num((data as WeekRow[]) ?? [], ['hours', 'rate', 'est_pay']);
  return remember<WeekRow[] | null>(`week:${weekStart}`, rows, null);
}

export async function myStatements(): Promise<Statement[] | null> {
  const { data, error } = await supabase.rpc('my_pay_statements');
  const rows = error ? null : num((data as Statement[]) ?? [], ['hours', 'amount']);
  return remember<Statement[] | null>('statements', rows, null);
}

// ---------------------------------------------------------------- payroll (owner; partner reads with partner_money)

export async function periods(): Promise<Period[] | null> {
  const { data, error } = await supabase.from('pay_periods')
    .select('id, start_date, end_date, status, closed_at, paid_at, note').order('start_date', { ascending: false }).limit(26);
  return error ? null : (data as Period[]) ?? [];
}

export async function lines(periodIds: string[]): Promise<Line[] | null> {
  if (!periodIds.length) return [];
  const { data, error } = await supabase.from('pay_lines')
    .select('id, period_id, person_id, hours, rate, amount, status, paid_at').in('period_id', periodIds);
  return error ? null : num((data as Line[]) ?? [], ['hours', 'rate', 'amount']);
}

export async function preview(periodId: string): Promise<Preview[]> {
  const { data } = await supabase.rpc('pay_period_preview', { period: periodId });
  return num((data as Preview[]) ?? [], ['approved_hours', 'amount', 'pending_hours']);
}

/** Owner "Needs you": periods that ended with approved hours to pay. 0 if not allowed or before 0022. */
export async function payrollReady(): Promise<number> {
  const { data, error } = await supabase.rpc('payroll_ready_count');
  return error ? 0 : Number(data ?? 0);
}

export async function addPeriod(start: string, end: string, note: string): Promise<string | null> {
  const { error } = await supabase.from('pay_periods').insert({ start_date: start, end_date: end, note: note || null });
  return fail(error);
}
export async function deletePeriod(id: string): Promise<string | null> {
  const { error } = await supabase.from('pay_periods').delete().eq('id', id);
  return fail(error);
}
export async function closePeriod(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('close_pay_period', { period: id });
  return fail(error);
}
export async function reopenPeriod(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('reopen_pay_period', { period: id });
  return fail(error);
}
/** personId null = everyone in the period. */
export async function markPaid(id: string, personId: string | null): Promise<string | null> {
  const { error } = await supabase.rpc('mark_pay_paid', { period: id, person: personId });
  return fail(error);
}
