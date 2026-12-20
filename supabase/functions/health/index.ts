// health — quick self-check for CrewHub's server side.
// GET → { ok, time, checks }. Called daily by .github/workflows/health.yml.
// Uses the project's own service role (injected by Supabase) to touch the people table.
// Public endpoint, so it returns ok/error only: no counts, no row data, no secret values.
// ?post=ops from the daily pg_cron job (x-cron-secret) also posts a short status to #ops.
// ?alerts=1 from pg_cron every 15 min (F65, 0077, x-cron-secret only): the health checks and
// Zuhayr's broken / fixed pushes (_shared/health_rules.ts).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { isTrustedCaller } from '../_shared/db.ts';
import { opsHealthPost } from '../_shared/sync.ts';
import { runHealth } from '../_shared/health_alerts.ts';
import type { Inputs, Row } from '../_shared/health_rules.ts';

/** The 15-minute health run, wired to the database. */
async function alerts(): Promise<Response> {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  try {
    const line = await runHealth({
      inputs: async () => { const { data, error } = await db.rpc('health_inputs'); if (error) throw error; return data as Inputs; },
      rows: async () => { const { data, error } = await db.from('health_checks').select('*'); if (error) throw error; return (data ?? []) as Row[]; },
      save: async (rows) => { const { error } = await db.from('health_checks').upsert(rows, { onConflict: 'key' }); if (error) throw error; },
      push: async (title, body) => {
        const { data: owners } = await db.from('people').select('id').eq('role', 'owner').eq('active', true);
        for (const o of owners ?? []) {
          const { error } = await db.rpc('notify', { person: o.id, kind: 'health', title, body, link: '?tab=remote', ref: 'health:' + title });
          if (error) console.error(`health push: ${error.message}`);
        }
      },
    });
    return new Response(JSON.stringify({ ok: true, result: line }), { headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

Deno.serve(async (req) => {
  if (new URL(req.url).searchParams.get('alerts') === '1') {
    if (!(await isTrustedCaller(req))) return new Response('{"ok":false}', { status: 401, headers: { 'Content-Type': 'application/json' } });
    return alerts();
  }
  const checks: Record<string, string> = {};
  let ok = true;

  try {
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { count, error } = await supabase.from('people').select('id', { count: 'exact', head: true });
    if (error) throw error;
    checks.database = 'ok'; // public endpoint: report reachability only, not counts
    void count;
  } catch (e) {
    ok = false;
    checks.database = `error: ${(e as Error).message}`;
  }

  // Secrets the sync functions need (names only, values never returned).
  for (const name of ['NOTION_TOKEN', 'SLACK_BOT_TOKEN', 'SLACK_SIGNING_SECRET']) {
    checks[name] = Deno.env.get(name) ? 'set' : 'missing';
    if (checks[name] === 'missing') ok = false;
  }

  if (new URL(req.url).searchParams.get('post') === 'ops' && await isTrustedCaller(req)) {
    try { await opsHealthPost(checks); } catch (e) { checks.ops_post = `error: ${(e as Error).message}`; }
  }

  return new Response(JSON.stringify({ ok, time: new Date().toISOString(), checks }), {
    status: ok ? 200 : 500,
    headers: { 'Content-Type': 'application/json' },
  });
});
