// Server-side Supabase client + the cron-secret check shared by the CrewHub functions.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase into every Edge Function.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

let client: SupabaseClient | null = null;

/** Service-role client. Bypasses RLS, so every query here must filter on purpose. */
export function admin(): SupabaseClient {
  if (!client) {
    client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false },
    });
  }
  return client;
}

/**
 * True when the request comes from our own schedule (pg_cron sends x-cron-secret, checked
 * against Supabase Vault) or from someone holding the service role key (manual runs).
 */
export async function isTrustedCaller(req: Request): Promise<boolean> {
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const auth = req.headers.get('authorization') ?? '';
  if (service && auth === `Bearer ${service}`) return true;
  const given = req.headers.get('x-cron-secret');
  if (!given) return false;
  const { data, error } = await admin().rpc('check_cron_secret', { given });
  return !error && data === true;
}

/** One line in sync_log, and the matching sync_state row. Never throws. */
export async function logSync(source: string, ok: boolean, message: string, finished = false): Promise<void> {
  try {
    await admin().from('sync_log').insert({ source, ok, message: message.slice(0, 2000) });
    const row: Record<string, unknown> = { source, updated_at: new Date().toISOString(), last_error: ok ? null : message.slice(0, 500) };
    if (finished && ok) row.last_synced = new Date().toISOString();
    await admin().from('sync_state').upsert(row);
  } catch (_) { /* logging must never break a sync */ }
}

/**
 * A step that logs only failures worked: clear its last_error and set last_synced (F20).
 * Updates an existing sync_state row only (no sync_log row, no new sources), so steps that
 * never failed don't add rows that could later look "behind".
 */
export async function markOk(source: string): Promise<void> {
  try {
    const now = new Date().toISOString();
    await admin().from('sync_state').update({ last_error: null, last_synced: now, updated_at: now }).eq('source', source);
  } catch (_) { /* logging must never break a sync */ }
}

/** The StepLog for _shared/sync_step.ts. */
export const syncLog = { fail: (s: string, m: string) => logSync(s, false, m), ok: markOk };

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
