// notify-send — delivers new notifications (0021): Web Push, and Slack DMs for some kinds,
// each only if the person's settings allow it. See _shared/notify.ts.
// Called by the notifications trigger through pg_net with x-cron-secret, or by hand with
// Bearer <service role key>. The 5-minute notion-sync runs the same step as a backup.
// verify_jwt is off in config.toml (pg_net can't send a user JWT); isTrustedCaller() is the gate.
import { isTrustedCaller, json, logSync, markOk } from '../_shared/db.ts';
import { resetPrefs, sendNotifications } from '../_shared/notify.ts';

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  try {
    resetPrefs();
    const notifications = await sendNotifications();
    await markOk('notify');
    return json({ ok: true, notifications });
  } catch (e) {
    await logSync('notify', false, (e as Error).message);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
});
