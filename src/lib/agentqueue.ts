// Agent work queue (F43, 0059): per agent its Slate commands not done yet, its follow-ups due
// (F38) and the Pipeline cards where it has the next move (F39). Shown as "Next up" on each
// Agents card; brain-sync writes the same lists to .tools/state/agent-queues.json for the
// agents. Owner only.
import { supabase } from './supabase';

export interface QCommand { id: string; kind: string; body: string; urgent: boolean; status: 'queued' | 'exported'; created_at: string; handoff: string | null; lead: string | null; lead_url: string | null }
export interface QFollowup { lead_id: string; business: string; follow_up: string; days_late: number; status: string | null; deal_stage: string | null; next_move: string | null; url: string | null }
export interface QCard { key: string; lead_id: string | null; client: string; stage: number; stage_name: string; what: string; stuck: string | null; since: string | null; url: string | null }
export interface AgentQueue { agent_id: string; commands: QCommand[]; followups: QFollowup[]; pipeline: QCard[] }
export type Queues = Record<string, AgentQueue>;

/** By agent name. null when it failed (the cards then show no Next up). */
export async function fetchQueues(): Promise<Queues | null> {
  const { data, error } = await supabase.rpc('agent_queues');
  return error || !data ? null : (data as Queues);
}

/** How many things an agent has waiting. */
export const queueSize = (q: AgentQueue | undefined) => (q ? q.commands.length + q.followups.length + q.pipeline.length : 0);
