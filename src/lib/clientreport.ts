// Monthly client reports (0089): early each month the database drafts "what we made for you in
// <month>" for every monthly (retainer) client with work that month. Owner only. Nothing is sent
// from Slate: Zuhayr copies it, sends it, then taps Sent or Skip so it leaves the list.
import { supabase } from './supabase';

export interface ClientReport {
  client_id: string;
  month: string;          // first day of the month, 'YYYY-MM-DD'
  body: string;
  shoots: number;
  delivered: number;
  client: string;
}

interface Row {
  client_id: string; month: string; body: string; shoots: number; delivered: number;
  clients: { name: string } | null;
}

/** Ready drafts, newest month first (max 30). null = didn't load. */
export async function readyReports(): Promise<ClientReport[] | null> {
  const { data, error } = await supabase.from('client_reports')
    .select('client_id, month, body, shoots, delivered, clients(name)')
    .eq('state', 'ready').order('month', { ascending: false }).limit(30);
  if (error || !data) return null;
  return (data as unknown as Row[]).map((r) => ({
    client_id: r.client_id, month: r.month, body: r.body, shoots: r.shoots, delivered: r.delivered,
    client: r.clients?.name ?? 'Client',
  }));
}

/** Sent / Skip hide it; 'ready' brings it back (Undo). Returns an error line or null. */
export async function markReport(r: ClientReport, state: 'sent' | 'skip' | 'ready'): Promise<string | null> {
  const { data, error } = await supabase.rpc('mark_client_report', { p_client: r.client_id, p_month: r.month, p_state: state });
  if (error) return "Couldn't save. Try again.";
  return data ? null : 'That report is gone.';
}
