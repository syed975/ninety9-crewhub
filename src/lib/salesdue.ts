// Sales desk → Due today (F38, 0056): Leads due a follow-up by agent (Owner chat), and the
// Booking Intake items the matcher made ("Intake matched: …", "New intake: …"). Owner only.
import { supabase } from './supabase';
import { remember } from './offline';

export interface DueLead {
  agent: string; agent_id: string | null; owner_chat: string | null; lead_id: string; business: string; follow_up: string;
  days_late: number; stage: number | null; status: string | null; deal_stage: string | null; next_move: string | null; url: string | null;
}
export interface DeskItem {
  id: string; kind: 'intake_matched' | 'intake_new'; title: string; created_at: string; lead_id: string | null;
  lead_url: string | null; intake_url: string | null; how: string | null; reviewed: boolean; error: string | null;
}
export interface SalesDue { today: string; on: boolean; intake_on: boolean; followups: DueLead[]; items: DeskItem[] }

/** null when it failed and nothing is saved on this phone. */
export async function fetchSalesDue(): Promise<SalesDue | null> {
  const { data, error } = await supabase.rpc('sales_due');
  return remember<SalesDue | null>('sales-due', error ? null : (data as SalesDue | null), null);
}

export async function deskItemDone(id: string): Promise<string | null> {
  const { error } = await supabase.rpc('cc_desk_item_done', { id });
  return error ? (/OWNER_ONLY/.test(error.message) ? 'Only Zuhayr can change this.' : error.message) : null;
}

/** Group the list by agent, keeping the server's order (agents by sort, then oldest due first). */
export function byAgent(list: DueLead[]): { agent: string; rows: DueLead[] }[] {
  const out: { agent: string; rows: DueLead[] }[] = [];
  for (const l of list) {
    const g = out.find((x) => x.agent === l.agent);
    if (g) g.rows.push(l); else out.push({ agent: l.agent, rows: [l] });
  }
  return out;
}
