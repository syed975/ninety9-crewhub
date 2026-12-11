// Booking Intake mirror (0025): part of the 5-minute notion-sync. Read-only on the Notion side:
// nothing is ever written to Notion from here. The table is a mirror, so rows whose Notion page
// is gone (deleted or in trash) are removed. Only runs the delete after a full, successful read.
import { admin } from './db.ts';
import { DS, queryAll } from './notion.ts';
import { intakeRows } from './booking_map.ts';

export async function syncBookingIntake(): Promise<string> {
  const db = admin();
  const pages = (await queryAll(DS.bookingIntake)).filter((p) => !p.archived && !p.in_trash);
  const rows = pages.map((p) => intakeRows(p));
  const now = new Date().toISOString();
  if (rows.length) {
    const { error: e1 } = await db.from('booking_intake').upsert(rows.map((r) => ({ ...r.pub, synced_at: now })), { onConflict: 'notion_id' });
    if (e1) throw new Error(`booking_intake: ${e1.message}`);
    const { error: e2 } = await db.from('booking_intake_private').upsert(rows.map((r) => r.priv), { onConflict: 'notion_id' });
    if (e2) throw new Error(`booking_intake_private: ${e2.message}`);
  }
  // Anything not seen in this full read is gone from Notion (private rows cascade).
  const keep = rows.map((r) => r.pub.notion_id);
  let del = db.from('booking_intake').delete();
  del = keep.length ? del.not('notion_id', 'in', `(${keep.map((k) => `"${k}"`).join(',')})`) : del.neq('notion_id', '');
  const { error: e3 } = await del;
  if (e3) throw new Error(`booking_intake cleanup: ${e3.message}`);
  return `${rows.length} intake row(s)`;
}
