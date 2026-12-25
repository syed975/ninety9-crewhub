// Delivery messages (0088): when a shoot goes to Delivered, the database writes a ready message
// (gallery link, Google review link, testimonial ask, monthly plan for business clients).
// Owner only. Nothing is sent from Slate: Zuhayr (or the Closer) copies it and sends it, then
// taps Sent or Skip so it leaves the list.
import { supabase } from './supabase';

export interface DeliveryMsg {
  shoot_id: string;
  body: string;
  has_gallery: boolean;
  created_at: string;
  title: string;
  client: string | null;
}

interface Row {
  shoot_id: string; body: string; has_gallery: boolean; created_at: string;
  shoots: { title: string } | null; clients: { name: string } | null;
}

/** Ready messages, newest first (max 20). null = didn't load. */
export async function readyMessages(): Promise<DeliveryMsg[] | null> {
  const { data, error } = await supabase.from('delivery_messages')
    .select('shoot_id, body, has_gallery, created_at, shoots(title), clients(name)')
    .eq('state', 'ready').order('created_at', { ascending: false }).limit(20);
  if (error || !data) return null;
  return (data as unknown as Row[]).map((r) => ({
    shoot_id: r.shoot_id, body: r.body, has_gallery: r.has_gallery, created_at: r.created_at,
    title: r.shoots?.title ?? 'Shoot', client: r.clients?.name ?? null,
  }));
}

/** Sent / Skip hide it; 'ready' brings it back (Undo). Returns an error line or null. */
export async function markMessage(shootId: string, state: 'sent' | 'skip' | 'ready'): Promise<string | null> {
  const { data, error } = await supabase.rpc('mark_delivery_message', { p_shoot: shootId, p_state: state });
  if (error) return "Couldn't save. Try again.";
  return data ? null : 'That message is gone.';
}
