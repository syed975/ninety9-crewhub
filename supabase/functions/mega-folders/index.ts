// mega-folders — a thin dispatcher (F19, 0037). The MEGA work itself runs in GitHub Actions
// (.github/workflows/mega-sorter.yml, scripts/mega-sorter/run.ts): Zuhayr's main 56 TB MEGA
// account is too big to log in to inside an Edge Function (2 s CPU, 256 MB).
// Started by mega_kick() (5-minute sync, only when jobs are queued, at most every 10 minutes)
// and by the owner buttons (mega_queue, mega_rename, mega_move, set_client_kind) through
// pg_net with x-cron-secret, or by hand with Bearer <service role key>. Never from the browser.
// Needs the Supabase secret GH_DISPATCH_TOKEN: a fine-grained GitHub token for
// syed975/ninety9-crewhub with "Contents: read and write" (what repository_dispatch needs).
import { isTrustedCaller, json, logSync, markOk } from '../_shared/db.ts';
import { dispatchRequest } from '../_shared/mega_dispatch.ts';

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  const token = Deno.env.get('GH_DISPATCH_TOKEN');
  if (!token) {
    await logSync('mega', false, 'GH_DISPATCH_TOKEN is not set, so the MEGA sorter was not started');
    return json({ ok: false, error: 'GH_DISPATCH_TOKEN is not set' }, 500);
  }
  const [url, init] = dispatchRequest(Deno.env.get('SUPABASE_URL') ?? '', token);
  const res = await fetch(url, init);
  if (!res.ok) {
    const msg = `GitHub dispatch failed: ${res.status}`;
    await logSync('mega', false, msg);
    return json({ ok: false, error: msg }, 502);
  }
  await markOk('mega');
  return json({ ok: true, mega: 'sorter dispatched' });
});
