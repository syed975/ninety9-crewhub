// Client kind (0037): retainer or marketplace, for the MEGA layout. Worked out from the Notion
// lead; the clients ↔ leads link doesn't exist yet, so the lead is found by business name
// (best effort, recorded in clients.lead_id / lead_match). In order:
//   1. the lead's Deal type when set: Retainer → retainer, One-off → marketplace
//   2. the lead's Source: a marketplace source → marketplace, any other → retainer
//   3. no lead / no Deal type or Source: private clients (Thumbtack etc., 0009/0011) are
//      marketplace, everyone else retainer.
// Zuhayr's pick in the app (kind_source 'owner') always wins: the sync never touches those rows.
// No network here; client_kind_step.ts does the reads and writes. Tested in client_kind_test.ts.

/** Lead sources that mean a marketplace job (Zuhayr's list, 12/11). Matched loosely, so
 *  "Google LSA" and "Google Local Services" both count. */
export const MARKETPLACE_SOURCES = [
  'Thumbtack', 'Craigslist', 'GigSalad', 'Yelp', 'Nextdoor', 'Eventective', 'Bark', 'Google LSA', 'Facebook Marketplace',
];
const MARKET_RE = /\b(thumbtack|craigslist|gig ?salad|yelp|nextdoor|eventective|bark|google (lsa|local services)|facebook marketplace|fb marketplace)\b/i;

export const isMarketplaceSource = (s: string | null | undefined) => !!s && MARKET_RE.test(s);

export type Kind = 'retainer' | 'marketplace';
export interface ClientRow { id: string; name: string; private: boolean; kind: Kind | null; kind_source: 'notion' | 'owner' | null; lead_id?: string | null; lead_match?: string | null }
export interface LeadRow { notion_id: string; business: string; source: string | null; deal_type?: string | null }
export interface KindUpdate { id: string; kind: Kind; kind_source: 'notion'; lead_id: string | null; lead_match: 'exact' | 'contains' | 'private' | 'none' }

/** Business names compared without case, punctuation, "the" or LLC / Inc / Co. */
export function normName(s: string): string {
  return s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(the|llc|inc|co|corp|ltd|pllc)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The lead for a client: same name first; else the one lead whose name contains the client's
 *  (or the other way), at least 4 characters. Two candidates = no match (best effort). */
export function matchLead(client: string, leads: LeadRow[]): { lead: LeadRow; how: 'exact' | 'contains' } | null {
  const c = normName(client);
  if (!c) return null;
  const exact = leads.filter((l) => normName(l.business) === c);
  if (exact.length) return { lead: exact.find((l) => l.deal_type) ?? exact.find((l) => l.source) ?? exact[0], how: 'exact' };
  if (c.length < 4) return null;
  const near = leads.filter((l) => { const b = normName(l.business); return b.length >= 4 && (b.includes(c) || c.includes(b)); });
  return near.length === 1 ? { lead: near[0], how: 'contains' } : null;
}

/** Deal type: "Retainer" → retainer, "One-off" → marketplace; anything else → null (not set). */
export function dealKind(t: string | null | undefined): Kind | null {
  const s = (t ?? '').trim().toLowerCase();
  if (s === 'retainer') return 'retainer';
  if (/^one[- ]?off$/.test(s)) return 'marketplace';
  return null;
}

/** The kind for one client, or null when the owner set it (never overwritten). */
export function deriveKind(c: ClientRow, leads: LeadRow[]): KindUpdate | null {
  if (c.kind_source === 'owner') return null;
  const m = matchLead(c.name, leads);
  const deal = dealKind(m?.lead.deal_type);
  if (m && deal) return { id: c.id, kind: deal, kind_source: 'notion', lead_id: m.lead.notion_id, lead_match: m.how };
  if (m?.lead.source) {
    return { id: c.id, kind: isMarketplaceSource(m.lead.source) ? 'marketplace' : 'retainer', kind_source: 'notion', lead_id: m.lead.notion_id, lead_match: m.how };
  }
  return { id: c.id, kind: c.private ? 'marketplace' : 'retainer', kind_source: 'notion', lead_id: m?.lead.notion_id ?? null, lead_match: c.private ? 'private' : 'none' };
}

/** Only the rows that change. */
export function kindUpdates(clients: ClientRow[], leads: LeadRow[]): KindUpdate[] {
  return clients.map((c) => [c, deriveKind(c, leads)] as const)
    .filter(([c, u]) => u && (u.kind !== c.kind || c.kind_source !== 'notion' || u.lead_id !== (c.lead_id ?? null) || u.lead_match !== (c.lead_match ?? null)))
    .map(([, u]) => u!);
}
