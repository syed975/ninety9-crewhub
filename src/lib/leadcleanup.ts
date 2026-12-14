// Lead cleanup (F61, 0072): Remote → Sales → Clean leads. Owner only. A dry run first (the server
// reads Notion Leads and counts), then Zuhayr confirms with those counts and the real run marks
// stale leads Lost and folds duplicates into the oldest page. Rules: supabase/functions/_shared/lead_cleanup.ts.
import { supabase } from './supabase';

export interface CleanItem { id: string; url: string; title: string; reason: string }
export interface CleanRun {
  id: string; dry: boolean; status: 'running' | 'ok' | 'error'; result: string | null; started_at: string; done_at: string | null;
  detail?: {
    counts?: { stale: number; duplicates: number; groups: number; review: number; scanned: number };
    stale?: CleanItem[]; duplicates?: { keeper: CleanItem; dups: CleanItem[] }[]; review?: { titles: string[]; urls: string[]; reason: string }[];
  } | null;
}
export interface CleanState {
  dry: CleanRun | null; real: CleanRun | null;
  switch: { enabled: boolean; last_run_at: string | null; last_result: string | null } | null;
  changed: { stale: number; duplicate: number };
}

export async function cleanState(): Promise<CleanState | null> {
  const { data, error } = await supabase.rpc('lead_cleanup_state');
  return error || !data ? null : (data as CleanState);
}

function words(msg: string): string {
  if (/OWNER_ONLY/.test(msg)) return 'Only Zuhayr can run this.';
  if (/RUNNING/.test(msg)) return 'A cleanup is already running.';
  if (/TOO_SOON/.test(msg)) return 'Just ran. Try again in a few seconds.';
  return msg;
}

/** Start a run. Returns its id, or an error in words. */
export async function startClean(dry: boolean): Promise<{ id: string } | { error: string }> {
  const { data, error } = await supabase.rpc('lead_cleanup_start', { dry });
  return error || !data ? { error: words(error?.message ?? 'No answer.') } : { id: String(data) };
}

/** Wait for a run to finish (checks every 2 s, up to max ms). null when it didn't in time. */
export async function waitRun(id: string, max = 90000): Promise<CleanRun | null> {
  const end = Date.now() + max;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 2000));
    const { data } = await supabase.from('lead_cleanup_runs').select('id, dry, status, result, started_at, done_at, detail').eq('id', id).maybeSingle();
    if (data && data.status !== 'running') return data as CleanRun;
  }
  return null;
}

/** The confirm text from a dry run. */
export function dryText(r: CleanRun): { question: string; detail: string; nothing: boolean } {
  const c = r.detail?.counts;
  if (!c) return { question: 'Clean leads?', detail: r.result ?? '', nothing: false };
  const nothing = c.stale + c.duplicates === 0;
  const parts = [`${c.stale} with no reply in 30+ days → Lost`, `${c.duplicates} duplicate${c.duplicates === 1 ? '' : 's'} folded into the oldest page`];
  if (c.review) parts.push(`${c.review} group${c.review === 1 ? '' : 's'} left for you to check`);
  const sample = (r.detail?.stale ?? []).slice(0, 5).map((s) => s.title).join(', ');
  return {
    question: nothing ? 'Nothing to clean right now.' : `Clean ${c.stale + c.duplicates} leads in Notion?`,
    detail: `${parts.join('. ')}. Out of ${c.scanned} leads read. No page is deleted.${sample ? ` First: ${sample}.` : ''}`,
    nothing,
  };
}
