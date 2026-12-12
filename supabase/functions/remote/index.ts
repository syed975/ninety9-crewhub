// remote — the server half of Zuhayr's remote control (0052). remote_run() records a row and
// calls this through pg_net with the cron secret (?run=<id>); never from the browser. It does
// the one action and reports back with remote_done(), which the buttons read (remote_state()).
//
//   sync       the 5-minute notion-sync, now (runSync)
//   leads      only the Leads step of it (syncLeads), for "Sync leads now" (0054)
//   mega       remote_run queued the shoots; this dispatches the MEGA sorter (GH_DISPATCH_TOKEN)
//   brain      repository_dispatch brain-sync (same token)
//   brief      the 7:30 AM brief, built now, to Zuhayr only
//   autopilot  deal clock + Got it → Notion + recurring shoots, now
//   health     secrets present (names only) and the sync status list
import { admin, isTrustedCaller, json, logSync } from '../_shared/db.ts';
import { runSync } from '../_shared/sync.ts';
import { syncLeads } from '../_shared/leads.ts';
import { autopilotNow, briefNow } from '../_shared/autopilot.ts';
import { dispatchRequest } from '../_shared/mega_dispatch.ts';
import { brainDispatchRequest } from '../_shared/sales_desk.ts';
import { brainResult, healthResult, leadsResult, megaResult, syncResult } from '../_shared/remote.ts';

type Out = { ok: boolean; text: string; detail?: unknown };

/** GitHub repository_dispatch: 'ok', 'no-token' or the HTTP status. */
async function dispatch(make: (url: string, token: string) => [string, RequestInit]): Promise<'ok' | 'no-token' | number> {
  const token = Deno.env.get('GH_DISPATCH_TOKEN');
  if (!token) return 'no-token';
  const [url, init] = make(Deno.env.get('SUPABASE_URL') ?? '', token);
  const res = await fetch(url, init);
  return res.ok ? 'ok' : res.status;
}

async function act(action: string, detail: Record<string, unknown> | null): Promise<Out> {
  switch (action) {
    case 'sync': {
      const out = await runSync();
      const r = syncResult(out);
      return { ...r, detail: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, String(v).slice(0, 200)])) };
    }
    case 'leads': {
      // Same logging as the 5-minute sync, so the freshness line and Needs you follow it.
      try {
        const out = await syncLeads();
        await logSync('notion_leads', true, out, true);
        return { ok: true, text: leadsResult(out) };
      } catch (e) {
        const msg = `error: ${String((e as Error).message ?? e).slice(0, 300)}`;
        await logSync('notion_leads', false, msg);
        return { ok: false, text: leadsResult(msg) };
      }
    }
    case 'mega': {
      const d = await dispatch(dispatchRequest);
      return { ok: d === 'ok' || d === 'no-token', text: megaResult(Number(detail?.queued ?? 0), d) };
    }
    case 'brain': {
      const d = await dispatch(brainDispatchRequest);
      return { ok: d === 'ok' || d === 'no-token', text: brainResult(d) };
    }
    case 'brief': return { ok: true, text: await briefNow() };
    case 'autopilot': {
      const text = await autopilotNow();
      return { ok: !/error/.test(text), text };
    }
    case 'health': {
      const checks: Record<string, string> = {};
      const { error } = await admin().from('people').select('id', { head: true, count: 'exact' });
      checks.database = error ? `error: ${error.message}` : 'ok';
      for (const name of ['NOTION_TOKEN', 'SLACK_BOT_TOKEN', 'SLACK_SIGNING_SECRET', 'GH_DISPATCH_TOKEN']) checks[name] = Deno.env.get(name) ? 'set' : 'missing';
      const { data: sync } = await admin().from('sync_state').select('source, last_synced, last_error').order('source');
      const r = healthResult(checks, (sync ?? []) as { source: string; last_error: string | null }[]);
      return { ...r, detail: { checks, sync: (sync ?? []).map((s) => ({ ...s, last_error: s.last_error?.slice(0, 200) ?? null })) } };
    }
  }
  return { ok: false, text: 'Unknown action.' };
}

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  const id = new URL(req.url).searchParams.get('run') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: 'bad run' }, 400);
  const { data: run } = await admin().from('remote_runs').select('id, action, status, detail').eq('id', id).maybeSingle();
  if (!run || run.status !== 'running') return json({ ok: false, error: 'not running' }, 404);
  let out: Out;
  try { out = await act(run.action, run.detail as Record<string, unknown> | null); }
  catch (e) { out = { ok: false, text: `Didn't work: ${String((e as Error).message ?? e).slice(0, 300)}` }; }
  await admin().rpc('remote_done', { run: id, ok: out.ok, result: out.text, detail: out.detail ?? null });
  return json({ ok: out.ok, result: out.text });
});
