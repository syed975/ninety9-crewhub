// remote-fire (0065) — the cockpit's server half. Called through pg_net with the cron secret, never
// from the browser:
//   ?cmd=<id>  a press was made (remote_commands insert trigger). Sends it once to the Remote runner
//              (Claude Code routine fire API; Supabase secrets REMOTE_RUNNER_URL, REMOTE_RUNNER_TOKEN)
//              and saves the answer with remote_fired(): picked + the run's session link, or failed.
//              Without the secrets: failed, "Remote runner not connected yet". Never retried.
//   ?sync=1    remote_sync_kick() (pg_cron): a drop is open, so dispatch the full brain-sync now
//              (GH_DISPATCH_TOKEN) to import the runner's answer file from the brain.
//   ?sync=light F59 (0070): a helper press was made (or Refresh): dispatch the light Remote sync
//              (remote-sync.yml) so the queue file reaches the brain and helper answers come in.
import { admin, isTrustedCaller, json } from '../_shared/db.ts';
import { brainDispatchRequest } from '../_shared/sales_desk.ts';
import { firedFrom, isHelperKind, NOT_CONNECTED, runnerRequest, syncEvent } from '../_shared/remote_fire.ts';
import { projectRef } from '../_shared/mega_dispatch.ts';

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  const q = new URL(req.url).searchParams;

  const ev = syncEvent(q.get('sync'));
  if (ev) {
    const token = Deno.env.get('GH_DISPATCH_TOKEN');
    if (!token) return json({ ok: false, error: 'no GH_DISPATCH_TOKEN' });
    const [url, init] = brainDispatchRequest(Deno.env.get('SUPABASE_URL') ?? '', token, ev);
    const res = await fetch(url, init);
    return json({ ok: res.ok, status: res.status });
  }

  const cmd = q.get('cmd') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(cmd)) return json({ error: 'bad cmd' }, 400);
  const { data: press, error } = await admin().rpc('remote_fire_text', { cmd });
  if (error) return json({ ok: false, error: error.message }, 500);
  if (!press) return json({ ok: false, error: 'not queued' }, 404); // already fired or answered
  // The runner treats a staging press as a test (it must not touch real agents or clients).
  const text = { ...(press as Record<string, unknown>), project: projectRef(Deno.env.get('SUPABASE_URL') ?? '') === 'oghbznqrrsslqutkgsaz' ? 'prod' : 'staging' };
  // F54: Claude Code tasks (the only kind an API call can start) can't start, pause or resume
  // other tasks, so these presses wait for the hourly "Slate Remote helper" chat, which reads
  // .tools/state/remote-queue.json. Everything else still goes to the API runner when connected.
  // F59: never mark a helper press picked (it stays queued with its helper time until the helper answers).
  if (isHelperKind((press as Record<string, unknown>).kind)) return json({ ok: true, helper: true });
  const call = runnerRequest(Deno.env.get('REMOTE_RUNNER_URL'), Deno.env.get('REMOTE_RUNNER_TOKEN'), text);
  if (!call) {
    await admin().rpc('remote_fired', { cmd, ok: false, error: NOT_CONNECTED });
    return json({ ok: false, error: NOT_CONNECTED });
  }
  let out: ReturnType<typeof firedFrom>;
  try {
    const res = await fetch(call[0], call[1]);
    let body: unknown = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    out = firedFrom(res.status, body);
  } catch (e) {
    // Unknown whether the run started: say so instead of retrying (no idempotency key).
    out = { ok: false, session_url: null, error: `Couldn't reach the runner (${String((e as Error).message ?? e).slice(0, 120)}). Check Remote runner runs before pressing again.` };
  }
  await admin().rpc('remote_fired', { cmd, ok: out.ok, session_url: out.session_url, error: out.error });
  return json({ ok: out.ok });
});
