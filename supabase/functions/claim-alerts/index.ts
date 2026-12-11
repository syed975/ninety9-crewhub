// claim-alerts — sends name-claim alerts right away (see _shared/claim_alerts.ts).
// Called by the name_claims trigger (0014) through pg_net with x-cron-secret, or by hand
// with Bearer <service role key>. The 5-minute notion-sync runs the same step as a backup.
// verify_jwt is off in config.toml (pg_net can't send a user JWT); isTrustedCaller() is the gate.
import { isTrustedCaller, json, logSync, markOk } from '../_shared/db.ts';
import { claimAlerts } from '../_shared/claim_alerts.ts';

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  try {
    const claims = await claimAlerts();
    await markOk('claims'); // clears an old error from the header dot (F20)
    return json({ ok: true, claims });
  } catch (e) {
    await logSync('claims', false, (e as Error).message);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
});
