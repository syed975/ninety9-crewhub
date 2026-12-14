// Remote control, booking proposals and Assign ▾ (0052). Owner only; RLS and the functions
// refuse everyone else. The work runs on the server (remote_run, the `remote` Edge Function).
import { supabase } from './supabase';

export type RemoteAction = 'sync' | 'mega' | 'brain' | 'scan' | 'brief' | 'autopilot' | 'remind' | 'nudge' | 'health' | 'leads' | 'dealclock';
export interface RemoteRun {
  id: string; status: 'running' | 'ok' | 'error'; result: string | null; detail: Record<string, unknown> | null;
  started_at: string; done_at: string | null; wait_s: number;
}
export interface RemoteState { now: string; runs: Partial<Record<RemoteAction | 'all', RemoteRun>>; proposals: number }

/** The last run of each button. null = didn't load. */
export async function remoteState(): Promise<RemoteState | null> {
  const { data, error } = await supabase.rpc('remote_state');
  return error || !data ? null : (data as RemoteState);
}

/** Start one. Returns an error line, or null. */
export async function remoteRun(action: RemoteAction): Promise<string | null> {
  const { error } = await supabase.rpc('remote_run', { action });
  if (!error) return null;
  const m = /TOO_SOON:(\d+)/.exec(error.message);
  if (m) return `Ran a moment ago. Try again in ${m[1]} s.`;
  if (/OWNER_ONLY/.test(error.message)) return 'Only Zuhayr can do this.';
  return navigator.onLine ? "That didn't go through. Try again." : 'No signal. Try again when you have signal.';
}

/** Sync everything (0062): Notion, leads, brain + agent feed, Autopilot in one call. Each keeps
 *  its own 2-minute guard on the server; one that ran a moment ago is skipped. */
export async function remoteRunAll(): Promise<string | null> {
  const { error } = await supabase.rpc('remote_run_all');
  if (!error) return null;
  const m = /TOO_SOON:(\d+)/.exec(error.message);
  if (m) return `Synced a moment ago. Try again in ${m[1]} s.`;
  if (/OWNER_ONLY/.test(error.message)) return 'Only Zuhayr can do this.';
  return navigator.onLine ? "That didn't go through. Try again." : 'No signal. Try again when you have signal.';
}

/** Who a button would message: [{ name, what }]. null = didn't load. */
export async function remotePreview(action: 'remind' | 'nudge'): Promise<{ name: string; what: string }[] | null> {
  const { data, error } = await supabase.rpc('remote_preview', { action });
  return error ? null : ((data as { name: string; what: string }[]) ?? []);
}

// ---------------------------------------------------------------- booking proposals

export interface Proposal {
  id: string; source: 'Lead' | 'Intake' | 'Deal Desk' | 'Messages'; client: string; day: string | null; start_time: string | null;
  place: string | null; kind: string | null; who: string | null; quote: string | null; lead_id: string | null; url: string | null;
  seen_at: string | null; created_at: string; shoots: { id: string; title: string; start_time: string | null }[];
}

/** Open proposals for Home (owner). [] for everyone else; null when the call failed. */
export async function openProposals(): Promise<Proposal[] | null> {
  const { data, error } = await supabase.rpc('booking_proposals_open');
  return error ? null : ((data as Proposal[]) ?? []);
}

export async function decideProposal(id: string, decision: 'not_shoot' | 'booked' | 'open', shoot: string | null = null): Promise<string | null> {
  const { error } = await supabase.rpc('booking_proposal_decide', { proposal: id, decision, shoot });
  return error ? (/NOT_FOUND/.test(error.message) ? 'That one is gone. Pull down to refresh.' : "That didn't go through. Try again.") : null;
}

// ---------------------------------------------------------------- Assign ▾

export interface MenuPart {
  ticket_id: string; part: 'shoot' | 'edit' | 'design'; kind: string | null; title: string; status: string; person_id: string | null;
  holder: string | null; assigned: boolean; seen_at: string | null; day: string | null; due: string | null; start_time: string | null; tentative: boolean | null;
}

/** The job's parts (a shoot's, or one ticket's job). null = didn't load. */
export async function assignMenu(t: { shoot?: string | null; ticket?: string | null }): Promise<MenuPart[] | null> {
  const { data, error } = await supabase.rpc('assign_menu', { shoot: t.shoot ?? null, ticket: t.ticket ?? null });
  return error ? null : ((data as MenuPart[]) ?? []);
}

const assignWhy = (m: string) => (/TICKET_TAKEN/.test(m) ? 'That part is done or gone. Pull down to refresh.'
  : /ALREADY_THEIRS/.test(m) ? 'They already have it.' : /NO_PERSON/.test(m) ? 'Pick someone on the team.'
  : /NOT_ALLOWED/.test(m) ? 'Only Zuhayr can assign.' : /NOT_HELD/.test(m) ? 'Nobody has that part now.' : "That didn't go through. Try again.");

/** Assign (moving it from the holder if there is one). Returns [error, clash warning]. */
export async function ownerAssign(ticket: string, person: string): Promise<[string | null, string | null]> {
  const { data, error } = await supabase.rpc('owner_assign', { ticket, person });
  return error ? [assignWhy(error.message), null] : [null, (data as string | null) ?? null];
}

export async function ownerUnassign(ticket: string): Promise<string | null> {
  const { error } = await supabase.rpc('owner_unassign', { ticket });
  return error ? assignWhy(error.message) : null;
}

/** Sales desk Finalized rows: Notion Shoot URL → the synced shoot's id (once the sync has it). */
export async function shootsForUrls(urls: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const idOf = (u: string) => /([0-9a-f]{32})(?:[?#].*)?$/i.exec(u.replace(/-/g, ''))?.[1]?.toLowerCase() ?? null;
  const ids = [...new Set(urls.map(idOf).filter((x): x is string => !!x))];
  if (!ids.length) return out;
  const dashed = ids.map((x) => `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`);
  const { data } = await supabase.from('shoots').select('id, notion_id').in('notion_id', [...ids, ...dashed]);
  for (const u of urls) {
    const k = idOf(u);
    const hit = (data ?? []).find((s) => String(s.notion_id).replace(/-/g, '').toLowerCase() === k);
    if (hit) out.set(u, hit.id as string);
  }
  return out;
}
