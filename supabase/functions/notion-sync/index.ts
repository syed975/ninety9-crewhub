// notion-sync — the 5-minute job (pg_cron, see 0008_sync_cron.sql).
// POST with x-cron-secret (from the schedule) or Bearer <service role key> (manual run).
// Optional ?full=1 ignores last_synced and re-reads every Shoot page (and every kept Leads page, 0034).
//
// verify_jwt is off in config.toml because pg_cron can't send a user JWT;
// isTrustedCaller() is the gate instead.
import { admin, isTrustedCaller, json, logSync } from '../_shared/db.ts';
import { runSync } from '../_shared/sync.ts';

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  try {
    if (new URL(req.url).searchParams.get('full') === '1') {
      await admin().from('sync_state').update({ last_synced: null }).in('source', ['notion', 'notion_leads']);
    }
    return json({ ok: true, ...(await runSync()) });
  } catch (e) {
    await logSync('notion', false, (e as Error).message);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
});
