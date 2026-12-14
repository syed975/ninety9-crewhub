// lead-cleanup (F61, 0072): mark stale leads Lost and fold duplicate Leads pages into the oldest one.
// Never deletes a page, never adds a select option, never touches William Matheny, Mahnoor Khan or
// Wood Sanchez / Nida Wood. Rules: _shared/lead_cleanup.ts.
//
// How it is called:
//   ?run=<id>       with the cron secret, by lead_cleanup_start() (Remote → Clean leads) or the
//                   nightly job lead_cleanup_nightly() (Autopilot switch, default off). The run row
//                   (lead_cleanup_runs) says dry or real.
//   ?dry=1 | ?dry=0 with Authorization: Bearer <Zuhayr's login JWT> (or the service role key), by
//                   hand. dry is the default; a real run needs ?dry=0.
// Dry: reads Leads (Status not Lost) and answers counts + full lists (title, url, reason).
// Real: same plan, then page by page (about 3 Notion calls a second, backoff on 429 / 5xx). Every
// change is a lead_cleanup_log row (status before/after, the text added, which fields were filled)
// so it can be reviewed or undone. A page already in the log, already Lost or with the cleanup line
// in Notes is skipped, so re-runs and continuations are safe. A run stops after ~110 s and starts a
// continuation of itself (lead_cleanup_kick, up to 30).
import { admin, isTrustedCaller, json } from '../_shared/db.ts';
import { DS, getDataSource, getPage, queryAll, updatePage } from '../_shared/notion.ts';
import {
  appendNotes, canMarkLost, centralDay, cleanLeadOf, type CleanLead, dupLine, fieldProps, mergedLine, missingFields,
  planCleanup, type Plan, staleLine, staleSkip,
} from '../_shared/lead_cleanup.ts';

const db = () => admin();
const today = () => centralDay(new Date().toISOString());
const nid = (id: string) => id.replace(/-/g, '').toLowerCase();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BUDGET_MS = 110_000;

// ~3 requests a second, with backoff when Notion says slow down or fails for a moment.
let lastCall = 0;
async function notion<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    const wait = lastCall + 340 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    try { return await fn(); } catch (e) {
      const m = String((e as Error).message ?? e);
      if (i >= 4 || !/→ (429|5\d\d)|rate limited|fetch failed|network/i.test(m)) throw e;
      await sleep(1000 * 2 ** i);
    }
  }
}

/** Is the bearer token Zuhayr's login (people.role owner, active)? */
async function ownerJwt(req: Request): Promise<boolean> {
  const tok = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!tok) return false;
  const { data } = await db().auth.getUser(tok);
  const uid = data?.user?.id;
  if (!uid) return false;
  const { data: p } = await db().from('people').select('id').eq('auth_user_id', uid).eq('role', 'owner').eq('active', true).maybeSingle();
  return !!p;
}

/** Everything the selectors need: Leads pages (not Lost) + Supabase facts. */
async function load(): Promise<{ leads: CleanLead[]; plan: Plan; dealIds: Set<string> }> {
  const raw = await notion(() => queryAll(DS.leads, { property: 'Status', select: { does_not_equal: 'Lost' } }));
  const pages = new Map(raw.filter((p) => !p.archived && !p.in_trash).map((p) => [p.id, p]));
  const [mirror, log, g, sl, bp, fz] = await Promise.all([
    db().from('leads_mirror').select('notion_id, contacted_at'),
    db().from('lead_cleanup_log').select('notion_id, kind').is('undone_at', null),
    db().from('deal_stage_log').select('lead_id'),
    db().from('shoot_leads').select('lead_notion_id'),
    db().from('booking_proposals').select('lead_notion_id').not('lead_notion_id', 'is', null),
    db().from('sales_finalizations').select('lead_notion_id').not('lead_notion_id', 'is', null),
  ]);
  for (const r of [mirror, log, g, sl, bp, fz]) if (r.error) throw new Error(r.error.message);
  const contacted = new Map((mirror.data ?? []).map((m) => [nid(m.notion_id), m.contacted_at as string | null]));
  const dealIds = new Set<string>([
    ...(g.data ?? []).map((x) => nid(x.lead_id)), ...(sl.data ?? []).map((x) => nid(x.lead_notion_id)),
    ...(bp.data ?? []).map((x) => nid(x.lead_notion_id)), ...(fz.data ?? []).map((x) => nid(x.lead_notion_id)),
  ]);
  // Pages marked Lost or as a duplicate by an earlier run (and not undone) are done.
  const done = new Set((log.data ?? []).filter((x) => x.kind !== 'merge').map((x) => nid(x.notion_id)));
  const leads = [...pages.values()].map((p) => cleanLeadOf(p, contacted.get(nid(p.id)) ?? null)).filter((l) => !done.has(nid(l.id)));
  return { leads, plan: planCleanup(leads, { dealIds }, today()), dealIds };
}

type LogRow = {
  run_id: string | null; notion_id: string; business: string; url: string; kind: 'stale' | 'duplicate' | 'merge'; keeper_id?: string | null;
  before_status: string | null; after_status: string | null; notes_added: string; fields_added?: string[];
  notion_created_at: string | null; source: string | null; owner_chat: string | null;
};
async function logRow(r: LogRow): Promise<void> {
  const { error } = await db().from('lead_cleanup_log').insert(r);
  if (error) throw new Error('log: ' + error.message);
}

/** Do the plan in Notion. Returns what was done and whether time ran out. */
async function apply(plan: Plan, runId: string | null, deadline: number, dealIds: Set<string>) {
  const schema = (await notion(() => getDataSource(DS.leads))).properties as Record<string, { type: string; [k: string]: unknown }>;
  if (!canMarkLost(schema)) throw new Error('Leads Status has no Lost option. Nothing changed.');
  if (schema['Notes']?.type !== 'rich_text') throw new Error('Leads Notes is not a text property. Nothing changed.');
  const d0 = today();
  const out = { merged: 0, duplicates: 0, stale: 0, skipped: 0, errors: [] as string[], more: false };
  const base = (l: CleanLead) => ({ notion_id: l.id, business: l.title.slice(0, 200), url: l.url, notion_created_at: l.created, source: l.source, owner_chat: l.ownerChat });

  for (const g of plan.duplicates) {
    for (const d of g.dups) {
      if (Date.now() > deadline) { out.more = true; return out; }
      try {
        const keeperPage = await notion(() => getPage(g.keeper.id));
        const dupPage = await notion(() => getPage(d.id));
        const keeper = cleanLeadOf(keeperPage), dup = cleanLeadOf(dupPage);
        // Changed since the plan was made (now Lost, cleaned, or got its own deal): leave it.
        if (keeper.status === 'Lost' || dup.status === 'Lost' || dup.notes.includes('[LOST] Duplicate of ') || dup.dealStage) { out.skipped++; continue; }
        const add = mergedLine(dup, d0);
        const fill = missingFields(keeper, dup);
        const notes = appendNotes(keeperPage.properties['Notes'], add);
        if (!notes) { out.skipped++; out.errors.push(`${keeper.title}: Notes full`); continue; }
        await notion(() => updatePage(keeper.id, { Notes: notes, ...fieldProps(schema, fill) }));
        await logRow({ run_id: runId, ...base(keeper), kind: 'merge', keeper_id: null, before_status: keeper.status, after_status: keeper.status,
          notes_added: add, fields_added: Object.keys(fill) });
        out.merged++;
        const line = dupLine(g.keeper);
        const dn = appendNotes(dupPage.properties['Notes'], line);
        await notion(() => updatePage(dup.id, { Status: { select: { name: 'Lost' } }, ...(dn ? { Notes: dn } : {}) }));
        await logRow({ run_id: runId, ...base(dup), kind: 'duplicate', keeper_id: keeper.id, before_status: dup.status, after_status: 'Lost', notes_added: dn ? line : '' });
        out.duplicates++;
      } catch (e) { out.errors.push(`${d.title}: ${String((e as Error).message ?? e).slice(0, 160)}`); }
    }
  }
  for (const s of plan.stale) {
    if (Date.now() > deadline) { out.more = true; return out; }
    try {
      const page = await notion(() => getPage(s.id));
      const l = cleanLeadOf(page);
      // Check again on the page as it is now (a reply may have landed since the read).
      if (staleSkip(l, { dealIds }, d0)) { out.skipped++; continue; }
      const line = staleLine(d0);
      const notes = appendNotes(page.properties['Notes'], line);
      await notion(() => updatePage(l.id, { Status: { select: { name: 'Lost' } }, ...(notes ? { Notes: notes } : {}) }));
      await logRow({ run_id: runId, ...base(l), kind: 'stale', before_status: l.status, after_status: 'Lost', notes_added: notes ? line : '' });
      out.stale++;
    } catch (e) { out.errors.push(`${s.title}: ${String((e as Error).message ?? e).slice(0, 160)}`); }
  }
  return out;
}

const summary = (p: Plan) =>
  `${p.counts.stale} stale, ${p.counts.duplicates} duplicate${p.counts.duplicates === 1 ? '' : 's'} in ${p.counts.groups} group${p.counts.groups === 1 ? '' : 's'}` +
  (p.counts.review ? `, ${p.counts.review} for you to check` : '');

async function run(dry: boolean, runId: string | null): Promise<{ ok: boolean; text: string; body: Record<string, unknown> }> {
  const started = Date.now();
  const { plan, dealIds } = await load();
  const lists = { stale: plan.stale, duplicates: plan.duplicates, review: plan.review, skipped: plan.skipped };
  if (dry) return { ok: true, text: `Would clean: ${summary(plan)}.`, body: { dry: true, counts: plan.counts, ...lists } };
  const out = await apply(plan, runId, started + BUDGET_MS, dealIds);
  const text = `Marked ${out.stale} stale Lost, folded ${out.duplicates} duplicate${out.duplicates === 1 ? '' : 's'}` +
    (out.skipped ? `, skipped ${out.skipped} that changed` : '') + (out.errors.length ? `, ${out.errors.length} failed` : '') +
    (out.more ? '. Still going.' : '.');
  return { ok: out.errors.length === 0, text, body: { dry: false, counts: plan.counts, done: out, review: plan.review } };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const runId = url.searchParams.get('run');
  if (runId) {
    // From lead_cleanup_start / nightly / kick, through pg_net with the cron secret.
    if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
    if (!/^[0-9a-f-]{36}$/.test(runId)) return json({ error: 'bad run' }, 400);
    const { data: r } = await db().from('lead_cleanup_runs').select('id, dry, status').eq('id', runId).maybeSingle();
    if (!r || r.status !== 'running') return json({ ok: false, error: 'not running' }, 404);
    const work = (async () => {
      try {
        const res = await run(r.dry, r.id);
        const more = !r.dry && (res.body.done as { more?: boolean })?.more;
        await db().rpc('lead_cleanup_done', { run: r.id, ok: res.ok, result: res.text, detail: res.body, more: !!more });
      } catch (e) {
        await db().rpc('lead_cleanup_done', { run: r.id, ok: false, result: `Didn't work: ${String((e as Error).message ?? e).slice(0, 280)}`, detail: null, more: false });
      }
    })();
    // pg_net gives up after 55 s; keep working after answering.
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) { rt.waitUntil(work); return json({ ok: true, started: r.id }); }
    await work;
    return json({ ok: true, done: r.id });
  }
  // By hand: owner JWT or service role. Dry unless ?dry=0.
  if (!(await isTrustedCaller(req)) && !(await ownerJwt(req))) return json({ error: 'owner only' }, 401);
  const dry = url.searchParams.get('dry') !== '0';
  try {
    const res = await run(dry, null);
    return json({ ok: res.ok, result: res.text, ...res.body });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message ?? e).slice(0, 300) }, 500);
  }
});
