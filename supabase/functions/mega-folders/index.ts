// mega-folders — makes each booked shoot's MEGA folders and links (0035, _shared/mega.ts).
// Started by mega_kick() / mega_queue() through pg_net with x-cron-secret (the 5-minute sync
// and Zuhayr's "Make folders now"), or by hand with Bearer <service role key>. Never from the
// browser. With no MEGA_EMAIL / MEGA_PASSWORD secrets it is a dry run.
import { isTrustedCaller, json, logSync } from '../_shared/db.ts';
import { runLive } from '../_shared/mega_live.ts';

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  try {
    return json({ ok: true, mega: await runLive() });
  } catch (e) {
    await logSync('mega', false, (e as Error).message);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
});
