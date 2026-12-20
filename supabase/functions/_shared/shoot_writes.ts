// F62 (0074): the Notion write-back queue for the Tickets screen. Run by the sales-desk function (kicked
// at once by tm_queue_write → sales_desk_kick) and by the 5-minute sync as backup, before it reads
// Shoot pages. Each claimed row writes the shoot as Slate has it now (shoot_writes_map.ts): a shoot with
// no Notion page yet gets one (Make ticket / New ticket), the rest get an update.
// A failure goes back to queued (3 tries), then error: the sync stops waiting on it (Notion wins again)
// and the Tickets screen shows the reason.
import { admin, logSync } from './db.ts';
import { createPage, DS, getDataSource, queryAll, updatePage } from './notion.ts';
import type { PersonLite } from './mapping.ts';
import type { Schema } from './sales_desk.ts';
import { pageOnce, shootWriteProps, slateKey, type PartNow, type ShootNow } from './shoot_writes_map.ts';
import { crewhubLineFor } from './crewhub_line.ts';
import { richText } from './notion.ts';
import { SHOOT_PROPS } from './mapping.ts';

type Claimed = { id: string; shoot_id: string; tries: number };

export async function shootWrites(): Promise<string> {
  const db = admin();
  const { data, error } = await db.rpc('shoot_writes_claim');
  if (error) {
    // Until 0074 has run the function isn't there: nothing to do.
    if (/shoot_writes_claim|does not exist|schema cache/i.test(error.message)) return 'no queue yet';
    throw new Error('claim: ' + error.message);
  }
  const rows = (data ?? []) as Claimed[];
  if (!rows.length) return '0 writes';
  const schema = (await getDataSource(DS.shoots)).properties as Schema;
  const { data: ppl, error: pErr } = await db.from('people').select('id, name, notion_user, notion_aliases, active');
  if (pErr) throw new Error('people: ' + pErr.message);
  const people = (ppl ?? []) as PersonLite[];
  let ok = 0;
  for (const w of rows) {
    try {
      const { data: s, error: sErr } = await db.from('shoots')
        .select('id, notion_id, title, kind, day, start_time, end_time, place, est_hours, status, notion_crew').eq('id', w.shoot_id).single();
      if (sErr) throw new Error(sErr.message);
      const { data: parts } = await db.from('tickets').select('part, status, person_id').eq('shoot_id', w.shoot_id).neq('status', 'cancelled');
      const { props, crew } = shootWriteProps(s as ShootNow, (parts ?? []) as PartNow[], people, schema);
      // F64: an existing page gets its CrewHub line in the same update (unassign → "Shoot: open" at once).
      // A new page keeps its key line until the notion_id is saved; writeBack replaces it next sync.
      const hasLine = schema[SHOOT_PROPS.crewhub]?.type === 'rich_text';
      const line = hasLine && s.notion_id ? await crewhubLineFor(db, w.shoot_id) : null;
      if (line) props[SHOOT_PROPS.crewhub] = richText(line);
      let notionId = s.notion_id as string | null;
      if (!notionId) {
        if (s.status === 'cancelled') { // made and removed before Notion had it: nothing to write
          await db.from('shoot_writes').update({ status: 'done', done_at: new Date().toISOString(), error: null }).eq('id', w.id);
          ok++;
          continue;
        }
        // A retry after a lost notion_id save finds the page it made last time (pageOnce, finding 5).
        const page = await pageOnce(w.shoot_id, s as ShootNow, props, schema,
          (filter) => queryAll(DS.shoots, filter), (p) => createPage(DS.shoots, p));
        notionId = page.id;
        if (page.found) await updatePage(notionId, props);
      } else {
        await updatePage(notionId, props);
      }
      // notion_crew = what Notion now says, so the #tickets posting rule (shouldPost) agrees at once.
      // A failed save fails the write (it retries and pageOnce finds the page), never a silent second page.
      // crewhub_note = the line the page shows now (the summary, or a new page's key line).
      const note = line ?? (hasLine && !s.notion_id ? `CrewHub · new from Slate · ${slateKey(w.shoot_id)}` : undefined);
      const { error: saveErr } = await db.from('shoots').update({ notion_id: notionId, ...(crew ? { notion_crew: crew } : {}), ...(note !== undefined ? { crewhub_note: note } : {}) }).eq('id', w.shoot_id);
      if (saveErr) throw new Error(`save notion_id ${notionId}: ${saveErr.message}`);
      await db.from('shoot_writes').update({ status: 'done', done_at: new Date().toISOString(), error: null }).eq('id', w.id);
      ok++;
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 500);
      const { error: back } = await db.from('shoot_writes').update({ status: w.tries >= 3 ? 'error' : 'queued', error: msg, locked_at: null }).eq('id', w.id);
      // A newer write for this shoot is already waiting (one queued per shoot): that one tries again.
      if (back) await db.from('shoot_writes').update({ status: 'error', error: msg, locked_at: null }).eq('id', w.id);
      await logSync('shoot-writes', false, `shoot ${w.shoot_id}: ${msg}`);
    }
  }
  return `${ok}/${rows.length} writes`;
}

/** True while a Tickets-screen change to this shoot is still on its way to Notion (the sync waits). */
export async function writePending(shootId: string): Promise<boolean> {
  const { data, error } = await admin().from('shoot_writes').select('id').eq('shoot_id', shootId).in('status', ['queued', 'working']).limit(1);
  return !error && !!data?.length;
}
