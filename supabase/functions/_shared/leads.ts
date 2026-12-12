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
import { keepLead, KEEP_FILTER, leadRow } from './leads_map.ts';
import { TZ } from './mapping.ts';
import { contactKeys } from './lead_keys.ts';

export async function syncLeads(): Promise<string> {
  const db = admin();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const [{ data: st }, { data: fullDay }] = await Promise.all([
    db.from('sync_state').select('last_synced').eq('source', 'notion_leads').maybeSingle(),
    db.from('app_config').select('value').eq('key', 'leads_full_day').maybeSingle(),
  ]);
  const full = !st?.last_synced || fullDay?.value !== today;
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

  if (keep.length) {
    const { error } = await db.from('leads_mirror').upsert(keep.map((r) => ({ ...r, synced_at: now })), { onConflict: 'notion_id' });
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
    await db.from('app_config').upsert({ key: 'leads_full_day', value: today, updated_at: now });
  }
  // "Got it" marks whose lead Deal Desk has since marked paid (Pay status moved on) are done.
  const { data: tidied } = await db.rpc('tidy_paid_marks');
  return `${full ? 'full' : 'changed'}: ${keep.length} lead(s), ${drop.length} dropped, ${tidied ?? 0} paid mark(s) cleared`;
}
