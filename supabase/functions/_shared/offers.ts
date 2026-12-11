// Shoot offers (0020), server side: mark offers expired once the shoot has started or
// someone else has the part. Runs in the 5-minute sync. The app already hides and refuses
// these (my_offers(), respond_offer()); this keeps the status right for Zuhayr's view.
// Telling the person about a new offer is done by notify() in the database (0021 notify-send).
import { admin } from './db.ts';

export async function expireOffers(): Promise<string> {
  const db = admin();
  const { data: late, error } = await db.from('ticket_offers').update({ status: 'expired' })
    .eq('status', 'offered').lte('expires_at', new Date().toISOString()).select('id');
  if (error) throw error;
  const { data: live, error: vErr } = await db.from('ticket_offers').select('id, tickets!inner(status)')
    .eq('status', 'offered').neq('tickets.status', 'open').limit(200);
  if (vErr) throw vErr;
  const gone = (live ?? []).map((o) => o.id as string);
  if (gone.length) {
    const { error: gErr } = await db.from('ticket_offers').update({ status: 'expired' }).in('id', gone).eq('status', 'offered');
    if (gErr) throw gErr;
  }
  return `offers expired ${(late?.length ?? 0) + gone.length}`;
}
