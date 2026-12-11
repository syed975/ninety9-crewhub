// Client kind (0037): retainer or marketplace, which decides the MEGA folder path
// (Retainers/<Client>/<YYYY-MM>/... or Marketplace jobs/<Client>/...). The sync works it out
// from the Notion lead's Source; Zuhayr can set it here and his pick wins (set_client_kind()).
import { supabase } from './supabase';

export type Kind = 'retainer' | 'marketplace';
export interface ClientKindRow {
  id: string; name: string; private: boolean;
  kind: Kind | null; kind_source: 'notion' | 'owner' | null; lead_match: 'exact' | 'contains' | 'private' | 'none' | null;
}

/** All clients, A to Z. null when the read failed. */
export async function clientKinds(): Promise<ClientKindRow[] | null> {
  const { data, error } = await supabase.from('clients').select('id, name, private, kind, kind_source, lead_match').order('name');
  return error ? null : (data as ClientKindRow[]) ?? [];
}

/** The kind used for folders (same rule as client_kind(), 0037). */
export const effectiveKind = (c: ClientKindRow): Kind => c.kind ?? (c.private ? 'marketplace' : 'retainer');

/** Where the kind came from, in plain words. */
export function kindSource(c: ClientKindRow): string {
  if (c.kind_source === 'owner') return 'Set by Zuhayr';
  if (c.lead_match === 'exact' || c.lead_match === 'contains') return 'From the Notion lead';
  if (c.lead_match === 'private' || (!c.kind && c.private)) return 'Private client, no lead source';
  return 'No lead found';
}

/** Owner: 'retainer', 'marketplace' or 'auto' (back to the sync). Returns an error or null. */
export async function setClientKind(id: string, kind: Kind | 'auto'): Promise<string | null> {
  const { error } = await supabase.rpc('set_client_kind', { client: id, new_kind: kind });
  if (!error) return null;
  return /OWNER_ONLY/.test(error.message) ? 'Only Zuhayr can do this.' : /NOT_FOUND/.test(error.message) ? 'That client is gone. Pull down to refresh.' : "That didn't go through. Try again.";
}
