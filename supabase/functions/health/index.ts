// health — quick self-check for CrewHub's server side.
// GET → { ok, time, checks }. Called daily by .github/workflows/health.yml.
// Uses the project's own service role (injected by Supabase) to touch the people table.
// Public endpoint, so it returns ok/error only: no counts, no row data, no secret values.
// ?post=ops from the daily pg_cron job (x-cron-secret) also posts a short status to #ops.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { isTrustedCaller } from '../_shared/db.ts';
import { opsHealthPost } from '../_shared/sync.ts';

Deno.serve(async (req) => {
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
