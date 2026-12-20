// The Agents board (F70, 0082): what each business agent did, what happened, how far along it is and
// what it brought in. One call (agent_board), one per opened agent (agent_detail). Owner and partner;
// the server leaves $ out for anyone without money and returns null for crew.
import { supabase } from './supabase';

import type { Board, Detail } from './agentwords';
export * from './agentwords';

export async function fetchBoard(): Promise<Board | null> {
  const { data, error } = await supabase.rpc('agent_board');
  return error || !data || typeof data !== 'object' || !('agents' in data) ? null : (data as Board);
}
export async function fetchDetail(id: string): Promise<Detail | null> {
  const { data, error } = await supabase.rpc('agent_detail', { agent: id });
  return error || !data ? null : (data as Detail);
}
/** Home's Remote strip line. null when it didn't load. */
export async function fetchLine(): Promise<{ running: number; failed: number; needs: number; reported: boolean } | null> {
  const { data, error } = await supabase.rpc('agent_board_line');
  return error || !data ? null : (data as { running: number; failed: number; needs: number; reported: boolean });
}
