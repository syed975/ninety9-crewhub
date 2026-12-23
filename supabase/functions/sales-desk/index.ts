// sales-desk (0039) — the server half of Command → Sales desk. Started through pg_net with the
// cron secret by sales_desk_kick() (after cc_sales_finalize / cc_agent_command), or by hand with
// Bearer <service role key>. Never from the browser.
//
// Each call:
//   1. Finalize queue (sales_finalize_claim): for each row, in steps that are safe to retry
//      (each step's result is saved before the next, so a retry never makes a second Shoot):
//        a. find this booking's Notion Shoots page, or create it (Crew empty → open tickets; no price),
//        b. Lead page: append "Finalized in Slate <date>" to Notes (never overwrite), Status Won,
//        c. queue a 'finalize' command to Deal Desk (the desk agent) with the deal and the price.
//      A failure marks the row 'error' with the reason; Zuhayr can retry it in the app.
//   1a. Tickets screen write-back queue (F62, shoot_writes.ts): Slate's changes → Notion Shoots.
//   1b. Undo of an auto-booked shoot (0054, sales_cancel_todo): the Notion Shoot's Stage → Cancelled.
//      The 5-minute sync then takes it off the schedule and cancels its open tickets.
//   2. Keep the Shoot Type options for the Finalize sheet (app_config shoot_types, daily).
//   3. Queued commands → repository_dispatch "brain-sync" so they reach the brain in about a
//      minute. Needs the Supabase secret GH_DISPATCH_TOKEN (same token as mega-folders). Without
//      it nothing breaks: brain-sync picks them up at its next hourly run (:17).
//      The state is saved in app_config sales_dispatch so the app can say which it will be.
import { admin, isTrustedCaller, json, logSync, markOk } from '../_shared/db.ts';
import { createPage, DS, getDataSource, getPage, queryAll, updatePage } from '../_shared/notion.ts';
import { centralParts } from '../_shared/mapping.ts';
import { shootWrites } from '../_shared/shoot_writes.ts';
import { brainDispatchRequest, cancelProps, dealDeskBody, type Final, leadProps, sameShoot, type Schema, shootProps, shootsNear, shouldDispatch, typeOptions } from '../_shared/sales_desk.ts';

const db = () => admin();
const today = () => centralParts(new Date().toISOString()).day ?? new Date().toISOString().slice(0, 10);

async function config(key: string): Promise<{ value: string | null; updated_at: string | null } | null> {
  const { data } = await db().from('app_config').select('value, updated_at').eq('key', key).maybeSingle();
  return data as { value: string | null; updated_at: string | null } | null;
}
const setConfig = (key: string, value: string) =>
  db().from('app_config').upsert({ key, value, updated_at: new Date().toISOString() });

async function finalizeOne(f: Final, shoots: Schema, leads: Schema): Promise<void> {
  const save = async (patch: Record<string, unknown>) => {
    const { error } = await db().from('sales_finalizations').update(patch).eq('id', f.id);
    if (error) throw new Error('save: ' + error.message);
  };
  // a. the Shoot
  if (!f.shoot_notion_id) {
    const { props } = shootProps(f, shoots, today());
    // Never two (0085): use the Shoot if someone already made it.
    const page = sameShoot(f, await queryAll(DS.shoots, shootsNear(f.day))) ?? await createPage(DS.shoots, props);
    f.shoot_notion_id = page.id;
    f.shoot_url = page.url ?? `https://www.notion.so/${page.id.replace(/-/g, '')}`;
    await save({ shoot_notion_id: f.shoot_notion_id, shoot_url: f.shoot_url });
  }
  // b. the Lead (none for a Finalize from an Intake / Deal Desk / Messages proposal, 0052)
  if (!f.lead_updated && f.lead_notion_id) {
    const lead = await getPage(f.lead_notion_id);
    const { props } = leadProps(leads, lead.properties?.Notes, `Finalized in Slate ${today()} (Shoot created).`);
    if (Object.keys(props).length) await updatePage(f.lead_notion_id, props);
    f.lead_updated = true;
    await save({ lead_updated: true });
  }
  if (!f.lead_updated) { f.lead_updated = true; await save({ lead_updated: true }); } // no lead: nothing to update
  // c. Deal Desk
  if (!f.command_id) {
    const { data: desk } = await db().from('sales_agents').select('id').eq('kind', 'desk').eq('active', true)
      .order('sort').limit(1).maybeSingle();
    if (!desk) throw new Error('No active desk agent (Deal Desk) to send the finalize to');
    const { data: cmd, error } = await db().from('agent_commands')
      .insert({ agent_id: desk.id, kind: 'finalize', body: dealDeskBody(f), lead_notion_id: f.lead_notion_id, urgent: true, created_by: null })
      .select('id').single();
    if (error) throw new Error('command: ' + error.message);
    await save({ command_id: cmd.id });
  }
  await save({ status: 'done', error: null, done_at: new Date().toISOString(), locked_at: null });
}

async function finalizeQueue(): Promise<string[]> {
  const out: string[] = [];
  const { data, error } = await db().rpc('sales_finalize_claim');
  if (error) throw new Error('claim: ' + error.message);
  const rows = (data ?? []) as Final[];
  const cached = await config('shoot_types');
  const stale = !cached?.updated_at || Date.now() - Date.parse(cached.updated_at) > 24 * 3600e3;
  if (!rows.length && !stale) return out;
  const shoots = (await getDataSource(DS.shoots)).properties as Schema;
  const opts = typeOptions(shoots);
  if (opts.length) await setConfig('shoot_types', JSON.stringify(opts));
  if (!rows.length) return out;
  const leads = (await getDataSource(DS.leads)).properties as Schema;
  for (const f of rows) {
    try {
      await finalizeOne(f, shoots, leads);
      out.push(`${f.business}: done`);
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 500);
      await db().from('sales_finalizations').update({ status: 'error', error: msg, locked_at: null }).eq('id', f.id);
      await logSync('sales-desk', false, `Finalize ${f.business}: ${msg}`);
      out.push(`${f.business}: ${msg}`);
    }
  }
  return out;
}

async function cancelQueue(): Promise<string[]> {
  const { data, error } = await db().rpc('sales_cancel_todo');
  if (error) throw new Error('cancel list: ' + error.message);
  const rows = (data ?? []) as Final[];
  if (!rows.length) return [];
  const props = cancelProps((await getDataSource(DS.shoots)).properties as Schema);
  const out: string[] = [];
  for (const f of rows) {
    try {
      if (!props) throw new Error('Shoots has no Stage property to set to Cancelled');
      await updatePage(f.shoot_notion_id!, props);
      await db().from('sales_finalizations').update({ cancelled_at: new Date().toISOString() }).eq('id', f.id);
      out.push(`${f.business}: cancelled`);
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 300);
      await logSync('sales-desk', false, `Undo ${f.business}: ${msg}`);
      out.push(`${f.business}: ${msg}`);
    }
  }
  return out;
}

async function dispatchBrain(): Promise<string> {
  const { count } = await db().from('agent_commands').select('id', { count: 'exact', head: true }).eq('status', 'queued');
  const last = await config('sales_dispatch');
  if (!shouldDispatch(count ?? 0, last ? { state: last.value, at: last.updated_at } : null, new Date())) return 'no dispatch';
  const token = Deno.env.get('GH_DISPATCH_TOKEN');
  if (!token) { await setConfig('sales_dispatch', 'no-token'); return 'no GH_DISPATCH_TOKEN: next hourly brain-sync'; }
  const [url, init] = brainDispatchRequest(Deno.env.get('SUPABASE_URL') ?? '', token);
  const res = await fetch(url, init);
  await setConfig('sales_dispatch', res.ok ? 'ok' : `failed ${res.status}`);
  if (!res.ok) await logSync('sales-desk', false, `GitHub dispatch failed: ${res.status}`);
  return res.ok ? 'brain-sync dispatched' : `dispatch failed ${res.status}`;
}

Deno.serve(async (req) => {
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  let finals: string[] = [];
  let ok = true;
  try { finals = await finalizeQueue(); } catch (e) {
    ok = false;
    await logSync('sales-desk', false, String((e as Error).message ?? e));
  }
  let cancels: string[] = [];
  try { cancels = await cancelQueue(); } catch (e) {
    ok = false;
    await logSync('sales-desk', false, String((e as Error).message ?? e));
  }
  // Tickets screen (F62, 0074): edits, assigns, removes and new tickets → the Notion Shoots pages.
  let writes = '';
  try { writes = await shootWrites(); } catch (e) {
    ok = false; writes = String((e as Error).message ?? e);
    await logSync('sales-desk', false, 'shoot writes: ' + writes);
  }
  // The Deal Desk command from a finalize is queued too, so dispatch after the queue.
  let dispatch = '';
  try { dispatch = await dispatchBrain(); } catch (e) { ok = false; dispatch = String((e as Error).message ?? e); }
  if (ok && !finals.some((x) => !x.endsWith(': done')) && !cancels.some((x) => !x.endsWith(': cancelled'))) await markOk('sales-desk');
  return json({ ok, finals, cancels, writes, dispatch });
});
