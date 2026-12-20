// Leads mirror (0034): part of the 5-minute notion-sync. Read-only on the Notion side: nothing
// is ever written to Notion from here. Owner-only table (it holds job values and pay status).
// Email and phone are never stored: only SHA-256 keys for matching Booking Intake (0056).
//
//   * Every run: pages edited since the last sync (10-minute overlap). Kept ones are upserted,
//     ones that no longer qualify (keepLead) are removed.
//   * Once a Central day (and on the first run or ?full=1): a full read of every qualifying
//     page, then rows not seen are removed (pages deleted, trashed or dropped below stage 4).
//
// Needs the Notion connection "Ninety9 CrewHub" to have access to the Leads database.
// Until it does, this step logs "Leads not shared" and the rest of the sync goes on.
import { admin } from './db.ts';
import { DS, queryAll } from './notion.ts';
import { keepLead, KEEP_FILTER, leadRow, RESEARCH_FILTER, researchLead, researchRow } from './leads_map.ts';
import { TZ } from './mapping.ts';
import { contactKeys } from './lead_keys.ts';

export async function syncLeads(): Promise<string> {
  const db = admin();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const [{ data: st }, { data: fullDay }, { data: fillDay }, { count: noCreated }] = await Promise.all([
    db.from('sync_state').select('last_synced').eq('source', 'notion_leads').maybeSingle(),
    db.from('app_config').select('value').eq('key', 'leads_full_day').maybeSingle(),
    db.from('app_config').select('value').eq('key', 'leads_backfill_day').maybeSingle(),
    // F64: rows still without the page's created time (all of them on prod on 12/19).
    db.from('leads_mirror').select('notion_id', { count: 'exact', head: true }).is('notion_created_at', null),
  ]);
  // A full read once a Central day, plus one more that day while rows lack their created time (backfill).
  const full = !st?.last_synced || fullDay?.value !== today || ((noCreated ?? 0) > 0 && fillDay?.value !== today);
  const since = st?.last_synced ? new Date(new Date(st.last_synced).getTime() - 10 * 60000).toISOString() : null;

  let pages;
  try {
    pages = full
      ? await queryAll(DS.leads, KEEP_FILTER)
      : await queryAll(DS.leads, { timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } });
  } catch (e) {
    const m = (e as Error).message;
    if (/→ 404|object_not_found|restricted_resource/.test(m)) throw new Error('Leads not shared with the CrewHub Notion connection');
    throw e;
  }
  const live = pages.filter((p) => !p.archived && !p.in_trash);
  // 0056: email/phone only as SHA-256 match keys for the Booking Intake matcher.
  const rows = await Promise.all(live.map(async (p) => ({ ...leadRow(p), ...(await contactKeys(p)) })));
  const keep = rows.filter(keepLead);
  const drop = [...rows.filter((r) => !keepLead(r)).map((r) => r.notion_id),
                ...pages.filter((p) => p.archived || p.in_trash).map((p) => p.id)];
  const now = new Date().toISOString();

  // F64: a row without a created time leaves the column out, so a known value is never overwritten
  // with null (a bulk upsert writes null into every column some other row in the batch has).
  for (const part of [keep.filter((r) => r.notion_created_at), keep.filter((r) => !r.notion_created_at).map(({ notion_created_at: _, ...r }) => r)]) {
    if (!part.length) continue;
    const { error } = await db.from('leads_mirror').upsert(part.map((r) => ({ ...r, synced_at: now })), { onConflict: 'notion_id' });
    if (error) throw new Error(`leads_mirror: ${error.message}`);
  }
  if (drop.length) {
    const { error } = await db.from('leads_mirror').delete().in('notion_id', drop);
    if (error) throw new Error(`leads_mirror drop: ${error.message}`);
  }
  if (full) {
    // Anything not in this full read is gone or no longer qualifies: every row it saw got
    // synced_at = now above, so older rows are the ones to remove.
    const { error } = await db.from('leads_mirror').delete().lt('synced_at', now);
    if (error) throw new Error(`leads_mirror cleanup: ${error.message}`);
    await db.from('app_config').upsert([{ key: 'leads_full_day', value: today, updated_at: now }, { key: 'leads_backfill_day', value: today, updated_at: now }]);
  }
  // F61 (0072): researched, never messaged → lead_research (the Pipeline's Research count). Same
  // pattern: changed pages every run, a full read once a day. A failure here never stops the mirror.
  try { await syncResearch(db, full, rows, pages.filter((p) => p.archived || p.in_trash).map((p) => p.id), now); }
  catch (e) { console.error('lead_research:', (e as Error).message); }
  // "Got it" marks whose lead Deal Desk has since marked paid (Pay status moved on) are done.
  const { data: tidied } = await db.rpc('tidy_paid_marks');
  const missing = keep.filter((r) => !r.notion_created_at).length;
  return `${full ? 'full' : 'changed'}: ${keep.length} lead(s), ${drop.length} dropped, ${tidied ?? 0} paid mark(s) cleared${missing ? `, ${missing} without created time` : ''}`;
}

async function syncResearch(db: ReturnType<typeof admin>, full: boolean, changed: ReturnType<typeof leadRow>[], gone: string[], now: string) {
  let rows = changed;
  if (full) {
    const pages = await queryAll(DS.leads, RESEARCH_FILTER);
    rows = pages.filter((p) => !p.archived && !p.in_trash).map((p) => leadRow(p));
  }
  const keep = rows.filter(researchLead);
  const drop = [...changed.filter((r) => !researchLead(r)).map((r) => r.notion_id), ...gone];
  const rows2 = keep.map((r) => researchRow(r));
  for (const part of [rows2.filter((r) => r.notion_created_at), rows2.filter((r) => !r.notion_created_at).map(({ notion_created_at: _, ...r }) => r)]) {
    if (!part.length) continue; // same as the mirror: never null over a known created time
    const { error } = await db.from('lead_research').upsert(part.map((r) => ({ ...r, synced_at: now })), { onConflict: 'notion_id' });
    if (error) throw new Error(error.message);
  }
  if (drop.length) await db.from('lead_research').delete().in('notion_id', drop);
  if (full) await db.from('lead_research').delete().lt('synced_at', now);
}
