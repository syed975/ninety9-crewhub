// Client kind (0037), the 5-minute sync's step: after the leads mirror, set clients.kind for
// every client Zuhayr hasn't set himself. Writes only rows that change. A changed kind moves
// that client's folders (trigger client_kind_changed, done by the MEGA worker).
import { admin } from './db.ts';
import { type ClientRow, kindUpdates, type LeadRow } from './client_kind.ts';

export async function clientKinds(): Promise<string> {
  const db = admin();
  const [{ data: clients, error: e1 }, { data: leads, error: e2 }] = await Promise.all([
    db.from('clients').select('id, name, private, kind, kind_source, lead_id, lead_match').or('kind_source.is.null,kind_source.neq.owner'),
    db.from('leads_mirror').select('notion_id, business, source, deal_type'),
  ]);
  if (e1) throw e1;
  if (e2) throw e2;
  const ups = kindUpdates((clients ?? []) as ClientRow[], (leads ?? []) as LeadRow[]);
  for (const u of ups) {
    // kind_source is checked again so an owner pick made during this run is never overwritten.
    const { error } = await db.from('clients').update({ kind: u.kind, kind_source: u.kind_source, lead_id: u.lead_id, lead_match: u.lead_match })
      .eq('id', u.id).or('kind_source.is.null,kind_source.neq.owner');
    if (error) throw error;
  }
  return `client kinds: ${ups.length} changed`;
}
