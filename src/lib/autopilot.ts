// Autopilot (0046): the jobs Slate runs on its own (deal clock, Got it → Notion, recurring
// shoots, 7:30 AM brief, 8:15 PM #ops digest), Zuhayr's switches, deal reminders, numbers,
// retainers and recurring shoot rules. Owner only (RLS and the functions refuse everyone else).
// The jobs themselves run in the 5-minute sync (supabase/functions/_shared/autopilot.ts).
import { supabase } from './supabase';
import { remember } from './offline';

export type JobKey = 'deal_clock' | 'paid_to_notion' | 'recurring_shoots' | 'owner_brief' | 'ops_digest'
  // F38 (0056)
  | 'pay_status' | 'stalled_writes' | 'intake_match' | 'followup_list' | 'team_last_log' | 'ticket_escalation';
export interface ApJob { key: JobKey; enabled: boolean; last_run_at: string | null; last_result: string | null }
export interface ApReminder { id: string; kind: string; deal: string; title: string; url: string | null; created_at: string }
export interface ApBrief {
  day: string; today: { title: string; time: string | null; crew: string | null }[]; no_crew_week: number;
  unconfirmed: number; unconfirmed_names: string; open_tickets: number; deposits_due: number; deposits_due_value: number;
  money_late: number; edits_due: number; follow_ups: number; reminders: number; sync_problems: string[];
  /** Pipeline (0057): deals past their expected time, and the 3 worst. */
  stuck?: number; stuck_top?: { reason: string; client: string }[];
}
export interface ApNumbers {
  week: string; stages: { stage: string; deals: number; value: number }[];
  quoted_week: number; booked_week: number; collected_week: number;
  sources: { source: string; won: number; lost: number; rate: number | null }[]; since: string | null;
}
export interface ApRetainer { id: string; client: string; monthly: number; monthly_next: number | null; since: string | null; note: string | null; active: boolean }
export interface ApRule {
  id: string; title: string; weekdays: number[]; start_time: string | null; hours: number; kind: string | null; place: string | null;
  crew: string[]; from_day: string; until_day: string | null; active: boolean; made: number; last_day: string | null;
}
export interface ApPaid { lead_id: string; deal: string | null; notion_at: string | null; notion_error: string | null; tries: number }
export interface Autopilot {
  jobs: ApJob[]; reminders: ApReminder[]; brief: ApBrief | null; numbers: ApNumbers | null;
  retainers: ApRetainer[]; recurring: ApRule[]; paid: ApPaid[];
}

/** The whole screen in one call. null when it failed and nothing is saved on this phone. */
export async function autopilotPage(): Promise<Autopilot | null> {
  const { data, error } = await supabase.rpc('autopilot_page');
  return remember<Autopilot | null>('autopilot', error ? null : (data as Autopilot | null), null);
}

const fail = (e: { message: string } | null) => (e ? e.message.replace(/^.*(OWNER_ONLY).*$/, 'Only Zuhayr can change this.') : null);

export async function setJob(job: JobKey, enabled: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('cc_autopilot_set', { job, enabled });
  return fail(error);
}

export async function reminderDone(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('cc_reminder_done', { id });
  return fail(error);
}

export interface RetainerInput { id: string | null; client: string; monthly: number; monthly_next: number | null; since: string | null; note: string | null; active: boolean }
export async function saveRetainer(r: RetainerInput): Promise<string | null> {
  if (!r.client.trim()) return 'Type the client.';
  if (!Number.isFinite(r.monthly) || r.monthly < 0) return 'Type the monthly amount.';
  const { error } = await supabase.rpc('cc_retainer_save', { ...r });
  return fail(error);
}
export async function deleteRetainer(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('cc_retainer_delete', { id });
  return fail(error);
}

export interface RuleInput {
  id: string | null; title: string; weekdays: number[]; start_time: string | null; hours: number; kind: string | null;
  place: string | null; crew: string[]; from_day: string | null; until_day: string | null; active: boolean;
}
export async function saveRule(r: RuleInput): Promise<string | null> {
  if (!r.title.trim()) return 'Type the shoot title (as it should read in Notion).';
  if (!r.weekdays.length) return 'Pick at least one day.';
  if (!(r.hours > 0 && r.hours <= 16)) return 'Hours: 0.5 to 16.';
  if (r.until_day && r.from_day && r.until_day < r.from_day) return 'Until is before From.';
  const { error } = await supabase.rpc('cc_recurring_save', { ...r });
  return fail(error);
}
export async function deleteRule(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('cc_recurring_delete', { id });
  return fail(error);
}

/** Command's money mix from Slate's retainer list. null = the list is empty (use the brain's). */
export async function retainerMix(): Promise<{ now: number; jan: number; rows: { client: string; monthly_now: number; monthly_jan: number; status: string | null; since: string | null; note: string | null }[] } | null> {
  const { data, error } = await supabase.rpc('retainer_mix');
  return error ? null : (data ?? null);
}

// ---------------------------------------------------------------- labels

export const JOBS: Record<JobKey, { name: string; what: string }> = {
  deal_clock: { name: 'Deal clock', what: 'Reminders to you for kickoff, confirm, deposits, balance, review, plan offer and stalled deals. Every 5 minutes, 8 AM to 9 PM. Never messages a client.' },
  paid_to_notion: { name: 'Got it → Notion', what: 'When you tap Got it on a deal, Slate marks the Notion lead paid within 5 minutes (Pay status, Collected, Paid on).' },
  recurring_shoots: { name: 'Recurring shoots', what: 'Makes the next 6 weeks of Notion Shoots from your rules below. Never the same date twice.' },
  owner_brief: { name: 'Morning brief', what: '7:30 AM push and Inbox: today, crew, tickets, deposits, edits, follow-ups, sync. Slack DM with counts only.' },
  ops_digest: { name: '#ops digest', what: '8:15 PM post in #ops, counts only. Turn on once Slack Manager\'s nightly digest is off, so #ops gets one.' },
  pay_status: { name: 'Pay status', what: 'Sets the Notion lead to Balance due once the shoot date passes with the deposit paid, and to Deposit overdue or Balance overdue once Pay due passes. Only if the lead still shows the old status.' },
  stalled_writes: { name: 'Nurture / Lost', what: 'Your Nurture 14 days or Lost tap on a stalled deal is written to the Notion lead (Deal stage, Next follow-up).' },
  intake_match: { name: 'Intake matcher', what: 'New Booking Intake rows are matched to a lead by email, phone, then business name, set Reviewed, and put on Sales desk. Never replies to anyone.' },
  followup_list: { name: 'Follow-up list', what: 'Sales desk → Due today: leads due a follow-up, by agent. Also saved to the brain so the sales chats read one list.' },
  team_last_log: { name: 'Team last log', what: 'Each chat\'s last log time from the brain shows on its Agents card. Updates with every brain sync.' },
  ticket_escalation: { name: 'Open tickets', what: 'A shoot ticket nobody took 48 hours after posting, or 72 hours before the shoot, gets one reminder to you. 8 AM to 9 PM.' },
};

export const REMINDER_KIND: Record<string, string> = {
  kickoff: 'Kickoff', confirm: 'Confirm', deposit_due: 'Deposit due', deposit_late: 'Deposit late', balance: 'Balance',
  balance_late: 'Balance late', monthly_late: 'Monthly late', review: 'Review', plan_offer: 'Plan offer', stalled: 'Stalled',
  ticket_open: 'Open ticket',
};

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "18:00" → "6 PM". */
export function clock12(hhmm: string | null): string {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

export const usd = (n: number | null | undefined) => '$' + Math.round(Number(n ?? 0)).toLocaleString('en-US');

/** The brief as lines (same rules as the push: zero lines left out). */
export function briefLines(b: ApBrief): string[] {
  const out: string[] = [];
  if (b.no_crew_week) out.push(`No crew yet: ${b.no_crew_week} this week`);
  if (b.unconfirmed) out.push(`Call time not confirmed: ${b.unconfirmed}${b.unconfirmed_names ? ` (${b.unconfirmed_names})` : ''}`);
  if (b.open_tickets) out.push(`Open tickets with no one: ${b.open_tickets}`);
  if (b.deposits_due) out.push(`Deposits due: ${b.deposits_due}${b.deposits_due_value ? ` (${usd(b.deposits_due_value)})` : ''}`);
  if (b.money_late) out.push(`Payments late: ${b.money_late}`);
  if (b.edits_due) out.push(`Edits due in 2 days: ${b.edits_due}`);
  if (b.follow_ups) out.push(`Warm leads due a follow-up: ${b.follow_ups}`);
  if (b.reminders) out.push(`Deal reminders open: ${b.reminders}`);
  if (b.stuck) out.push(`Stuck in pipeline: ${b.stuck}${b.stuck_top?.length ? ` (${b.stuck_top.map((x) => `${x.reason}: ${x.client}`).join('; ')})` : ''}`);
  if (b.sync_problems.length) out.push(`Sync problems: ${b.sync_problems.join(', ')}`);
  return out;
}

// ---------------------------------------------------------------- F38 (0056)

export interface ApRef { id: string; kind: string; lead_id: string; deal_stage: string | null; ticket_id: string | null; shoot_id: string | null; ticket_title: string | null }
export interface ApWrite { id: string; kind: 'pay_status' | 'nurture' | 'lost'; deal: string | null; to: string | null; created_at: string; notion_at: string | null; error: string | null; tries: number; skipped: string | null }
export interface ApIntake { intake_id: string; name: string; how: string | null; matched_at: string; notion_at: string | null; error: string | null; tries: number; skipped: string | null }
export interface ApMore { stalled_on: boolean; refs: ApRef[]; writes: ApWrite[]; intake: ApIntake[] }

/** Reminder buttons, Notion writes and intake matches (0056). null when it failed. */
export async function autopilotMore(): Promise<ApMore | null> {
  const { data, error } = await supabase.rpc('autopilot_more');
  return remember<ApMore | null>('autopilot-more', error ? null : (data as ApMore | null), null);
}

/** A stalled deal: Nurture 14 days or Lost. The screen waits 10 s (Undo) before calling this. */
export async function stalledDecide(reminder: string, choice: 'nurture' | 'lost'): Promise<string | null> {
  const { error } = await supabase.rpc('cc_stalled_decide', { reminder, choice });
  if (!error) return null;
  if (/JOB_OFF/.test(error.message)) return 'Nurture / Lost is off in Autopilot.';
  if (/ALREADY/.test(error.message)) return 'Already done.';
  return fail(error);
}
