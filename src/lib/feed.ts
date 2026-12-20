// Agent feed, remote control v2 and auto-book (0054). Owner only: RLS and the functions refuse
// everyone else. Agents write JSON to Inbox/Slate/ in the brain; brain-sync imports it
// (agent_feed_import). Nothing here talks to an agent directly: "Run agent" queues a command
// the agent picks up at its next run.
import { supabase } from './supabase';
import type { RemoteState } from './remote';
import type { JobKey } from './autopilot';

export type FeedKind = 'lead' | 'booking' | 'task' | 'note' | 'status' | 'metric';
export type Health = 'ok' | 'wn' | 'dg' | 'none';

export interface FeedAgent {
  id: string; name: string; kind: string; active: boolean; is_new: boolean; last_at: string | null; health: Health; n: number;
  last_status: string | null; status_at: string | null;
}
export interface FeedReport {
  id: string; agent_id: string; agent: string; kind: FeedKind; title: string; body: string | null; link: string | null; ref: string | null;
  data: Record<string, unknown>; at: string; state: 'info' | 'open' | 'done' | 'dismissed' | 'expired'; lead: string | null; lead_url: string | null;
  proposal_status: string | null;
}
export interface Feed { agents: FeedAgent[]; reports: FeedReport[] }

/** The feed (newest first). null = didn't load. */
export async function agentFeed(agent: string | null = null, kind: FeedKind | null = null, lim = 60): Promise<Feed | null> {
  const { data, error } = await supabase.rpc('agent_feed', { agent, kind, lim });
  return error || !data || Array.isArray(data) ? null : (data as Feed);
}

export interface FeedNeed {
  type: 'task' | 'agent' | 'auto' | 'leads'; id: string; rank: number; title: string; detail: string; link?: string | null;
  at: string | null; undo_until?: string;
}
/** Zuhayr's Needs you rows from agents, auto-book and the Leads sync. [] for everyone else; null when it failed. */
export async function feedNeeds(): Promise<FeedNeed[] | null> {
  const { data, error } = await supabase.rpc('feed_needs');
  return error ? null : ((data as FeedNeed[]) ?? []);
}

function why(msg: string): string {
  if (/OWNER_ONLY/.test(msg)) return 'Only Zuhayr can do this.';
  const m = /TOO_SOON:(\d+)/.exec(msg);
  if (m) return `Ran a moment ago. Try again in ${m[1]} s.`;
  if (/TOO_LATE/.test(msg)) return 'Undo was open for 24 hours. Cancel the shoot in Notion.';
  if (/NO_AGENT/.test(msg)) return 'That agent is off or gone.';
  if (/EMPTY/.test(msg)) return 'Write what every agent should do.';
  if (/TOO_LONG/.test(msg)) return 'Keep it under 2,000 characters.';
  if (/NOT_FOUND/.test(msg)) return 'That one is gone. Pull down to refresh.';
  return navigator.onLine ? "That didn't go through. Try again." : 'No signal. Try again when you have signal.';
}

export const reportSet = async (id: string, state: 'done' | 'dismissed' | 'open') => {
  const { error } = await supabase.rpc('agent_report_set', { id, state });
  return error ? why(error.message) : null;
};
/** "Later" on an agent ask (F64, 0076): off Needs you for a day, still open in the agent's feed. */
export const reportSnooze = async (id: string, hours = 24) => {
  const { error } = await supabase.rpc('agent_report_snooze', { id, hours });
  return error ? why(error.message) : null;
};
export const newAgentOk = async (agent: string, keep: boolean) => {
  const { error } = await supabase.rpc('agent_new_ok', { agent, keep });
  return error ? why(error.message) : null;
};
export const autoBookUndo = async (proposal: string) => {
  const { error } = await supabase.rpc('auto_book_undo', { proposal });
  return error ? why(error.message) : null;
};
export const autoBookSeen = async (proposal: string) => {
  const { error } = await supabase.rpc('auto_book_seen', { proposal });
  return error ? why(error.message) : null;
};
export const setAutoBook = async (enabled: boolean) => {
  const { error } = await supabase.rpc('cc_auto_book_set', { enabled });
  return error ? why(error.message) : null;
};

// ---------------------------------------------------------------- remote control v2

export interface PanelLog { id: string; action: string; status: 'running' | 'ok' | 'error'; result: string | null; agent: string | null; started_at: string; done_at: string | null; by: string | null }
export interface Panel extends RemoteState {
  log: PanelLog[];
  agent_runs: Record<string, { result: string; started_at: string; wait_s: number }>;
  jobs: { key: JobKey; enabled: boolean; last_run_at: string | null; last_result: string | null }[];
  auto_book: boolean;
  leads: { synced_at: string | null; error: string | null; setup: boolean; mirror_at: string | null };
  counts: { total: number; warm: number; contacted_week: number; booked: number };
  agents: { id: string; name: string; kind: string; last_at: string | null; health: Health }[];
  // 0062 (absent on an older server; the screen falls back):
  /** Pipeline deals past their expected time (pipeline_stuck()). */
  stuck?: { count: number; top: { reason: string; client: string; key: string }[] } | null;
  /** Needs you rows plus open booking proposals. */
  needs?: number;
  /** autopilot_switches (0059), e.g. stage_from_tags. */
  switches?: { key: string; enabled: boolean; last_run_at: string | null; last_result: string | null }[];
}

/** Everything the panel draws. null = didn't load (or not Zuhayr). */
export async function remotePanel(): Promise<Panel | null> {
  const { data, error } = await supabase.rpc('remote_panel');
  return error || !data || typeof data !== 'object' || Array.isArray(data) || !('runs' in data) ? null : (data as Panel);
}

/** Run agent (id) or Tell everyone (null + body). Returns an error line or null. */
export async function remoteAgent(agent: string | null, body: string | null = null): Promise<string | null> {
  const { error } = await supabase.rpc('remote_agent', { agent, body });
  return error ? why(error.message) : null;
}

// ---------------------------------------------------------------- freshness

/** Leads freshness: ok under 15 min, amber to 60, red after (or never synced). */
export function leadsTone(at: string | null, now = Date.now()): 'ok' | 'wn' | 'dg' {
  if (!at) return 'dg';
  const m = (now - Date.parse(at)) / 60000;
  return m < 15 ? 'ok' : m < 60 ? 'wn' : 'dg';
}

/** "Leads updated 4 min ago" / "2 h ago" / "never". */
export function leadsAgo(at: string | null, now = Date.now()): string {
  if (!at) return 'Leads not synced yet';
  const m = Math.max(0, Math.floor((now - Date.parse(at)) / 60000));
  if (m < 1) return 'Leads updated just now';
  if (m < 60) return `Leads updated ${m} min ago`;
  const hrs = Math.floor(m / 60);
  return hrs < 48 ? `Leads updated ${hrs} h ago` : `Leads updated ${Math.floor(hrs / 24)} days ago`;
}

/** Agent health words for a card. */
export function healthText(last: string | null, now = Date.now()): string {
  if (!last) return 'No reports yet';
  const m = Math.max(0, Math.floor((now - Date.parse(last)) / 60000));
  const t = m < 60 ? `${m} min` : m < 2880 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} days`;
  return `Last report ${t} ago`;
}

export interface LeadsFresh { synced_at: string | null; error: string | null; setup: boolean; mirror_at: string | null }
/** The Leads step's last good run. null = didn't load (or not Zuhayr). */
export async function leadsFresh(): Promise<LeadsFresh | null> {
  const { data, error } = await supabase.rpc('leads_fresh');
  return error || !data || Array.isArray(data) ? null : (data as LeadsFresh);
}
