// Sales desk (0039): one owner-only call (sales_desk()) for the whole screen, and the owner
// writes. Nothing here calls Notion or GitHub: the database queues the work, the sales-desk
// Edge Function and brain-sync carry it on (see 0039_sales_desk.sql).
import { supabase } from './supabase';
import { centralHour, clock } from './when';

export type AgentKind = 'sales' | 'research' | 'desk' | 'ops' | 'build';
export interface SdAgent { id: string; name: string; kind: AgentKind; channel: string | null; match: string[]; active: boolean; sort: number }
export interface SdLead {
  id: string; business: string; stage: number | null; status: string | null; warm: boolean; value: number | null; deposit: number | null;
  source: string | null; follow_up: string | null; url: string | null; deal_stage: string | null; owner_chat: string | null;
  next_move: string | null; move_due: string | null; deal_date: string | null; agent_id: string | null; warming: boolean; finalize: boolean;
}
export type CmdKind = 'command' | 'outreach' | 'finalize' | 'remote';
export interface SdCommand {
  id: string; agent: string; agent_id: string; kind: CmdKind; body: string; lead: string | null; lead_id: string | null; urgent: boolean;
  status: 'queued' | 'exported' | 'done'; created_at: string; exported_at: string | null; done_at: string | null; path: string | null;
}
export interface SdFinal {
  id: string; lead_id: string; business: string; service: string | null; day: string; start: string | null; hours: number; place: string | null;
  price: number; deposit: number; status: 'queued' | 'working' | 'done' | 'error'; error: string | null; shoot_url: string | null; created_at: string; done_at: string | null;
}
export interface SdHandoff { to: string; from: string; title: string; file: string; due: string | null; overdue: boolean }
export interface SalesDesk {
  today: string; agents: SdAgent[]; leads: SdLead[]; commands: SdCommand[]; finals: SdFinal[];
  handoffs: SdHandoff[]; chats: { role: string; last_at: string | null; last_line: string | null }[];
  leads_synced_at: string | null; brain_at: string | null; dispatch: { state: string; at: string } | null; types: string[]; crew: string[];
}

/** The screen's data. null = it didn't load (offline, or 0039 not deployed yet). */
export async function fetchSalesDesk(): Promise<SalesDesk | null> {
  const { data, error } = await supabase.rpc('sales_desk');
  return error || !data ? null : (data as SalesDesk);
}

function why(msg: string): string {
  if (/OWNER_ONLY/.test(msg)) return 'Only Zuhayr can do this.';
  if (/NO_AGENT/.test(msg)) return 'That agent is off or gone. Pull down to refresh.';
  if (/BAD_KIND/.test(msg)) return 'Pick a kind.';
  if (/NOT_FOUND/.test(msg)) return 'That lead is gone from the mirror. Pull down to refresh.';
  if (/ALREADY/.test(msg)) return 'This lead is already finalized. If it failed, use Try again under Finalized.';
  if (/NAME_TAKEN/.test(msg)) return 'Another agent has that name.';
  if (/BAD_NAME/.test(msg)) return 'Use letters, numbers, spaces, dots, dashes or & (max 60).';
  if (/PAST_DATE/.test(msg)) return 'Pick today or a later date.';
  if (/NO_DATE/.test(msg)) return 'Pick a date.';
  if (/BAD_TIME/.test(msg)) return 'Start time looks wrong.';
  if (/BAD_HOURS/.test(msg)) return 'Hours must be more than 0 and at most 24.';
  if (/BAD_PRICE/.test(msg)) return 'Enter the price.';
  if (/BAD_DEPOSIT/.test(msg)) return 'Deposit can\'t be more than the price.';
  if (/TOO_LONG/.test(msg)) return 'Keep it under 2,000 characters.';
  if (/EMPTY/.test(msg)) return 'Write what the agent should do.';
  return 'That didn\'t go through. Try again.';
}

/** Queue a command for an agent. Returns an error or null. */
export async function sendCommand(agent: string, kind: CmdKind, body: string, lead: string | null = null, urgent = false): Promise<string | null> {
  const { error } = await supabase.rpc('cc_agent_command', { agent, kind, body, lead, urgent });
  return error ? why(error.message) : null;
}

/** Tell everyone (0042): one command row per agent in `ids` (still active). Returns how many got it, or an error. */
export async function broadcast(body: string, ids: string[], urgent = false): Promise<{ n?: number; error?: string }> {
  const { data, error } = await supabase.rpc('cc_agent_broadcast', { body, agents: ids, urgent });
  return error ? { error: why(error.message) } : { n: data as number };
}

export async function saveAgent(a: { id: string | null; name: string; kind: AgentKind; channel: string; match: string[]; active: boolean; sort: number }): Promise<string | null> {
  const { error } = await supabase.rpc('cc_sales_agent_save', { id: a.id, name: a.name, kind: a.kind, channel: a.channel, match: a.match, active: a.active, sort: a.sort });
  return error ? why(error.message) : null;
}

export interface FinalizeIn { lead: string; day: string; start_time: string | null; hours: number; place: string; service: string; crew: string[]; price: number; deposit: number; note: string }
/** Queue a finalize. Returns its id, or an error. */
export async function finalizeLead(f: FinalizeIn): Promise<{ id?: string; error?: string }> {
  const { data, error } = await supabase.rpc('cc_sales_finalize', {
    lead: f.lead, day: f.day, start_time: f.start_time, hours: f.hours, place: f.place, service: f.service,
    crew: f.crew, price: f.price, deposit: f.deposit, note: f.note,
  });
  return error ? { error: why(error.message) } : { id: data as string };
}

/** Finalize from a booking proposal (0052): `lead` is the proposal id here. */
export async function finalizeFromProposal(f: FinalizeIn): Promise<{ id?: string; error?: string }> {
  const { data, error } = await supabase.rpc('booking_proposal_finalize', {
    proposal: f.lead, day: f.day, start_time: f.start_time, hours: f.hours, place: f.place, service: f.service,
    crew: f.crew, price: f.price, deposit: f.deposit, note: f.note,
  });
  return error ? { error: /NOT_FOUND/.test(error.message) ? 'That one was already handled. Pull down to refresh.' : why(error.message) } : { id: data as string };
}

export async function retryFinalize(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('cc_sales_finalize_retry', { id });
  return error ? why(error.message) : null;
}

/** One finalize row (the sheet waits on it after submit). */
export async function finalStatus(id: string): Promise<Pick<SdFinal, 'status' | 'error' | 'shoot_url'> | null> {
  const { data, error } = await supabase.from('sales_finalizations').select('status, error, shoot_url').eq('id', id).maybeSingle();
  return error ? null : (data as Pick<SdFinal, 'status' | 'error' | 'shoot_url'> | null);
}

/** The next hourly brain-sync (:17, 8 AM–11 PM Central). */
export function nextBrainRun(now = Date.now()): number {
  let t = Math.floor(now / 3600000) * 3600000 + 17 * 60000; // :17 of this UTC hour (Central is a whole-hour offset)
  if (t <= now) t += 3600000;
  for (let i = 0; i < 30 && !(centralHour(t) >= 8 && centralHour(t) <= 23); i++) t += 3600000;
  return t;
}

/** True when the last dispatch worked (in the last week): commands reach the brain in ~1 minute. */
export const fastPath = (d: SalesDesk) => d.dispatch?.state === 'ok' && Date.now() - Date.parse(d.dispatch.at) < 7 * 864e5;

/** "Goes to Email Manager at its next run (in the brain in about a minute)." */
export function whenText(d: SalesDesk, agent: string): string {
  return `Goes to ${agent} at its next run (in the brain ${fastPath(d) ? 'in about a minute' : 'by ~' + clock(nextBrainRun())}).`;
}
