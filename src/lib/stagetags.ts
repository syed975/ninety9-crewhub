// Stage from tags (F43, 0059, Autopilot): the switch, last run and the Stage writes to Notion.
// Owner only. The job itself runs in the 5-minute sync (supabase/functions/_shared/stage_tags.ts).
import { supabase } from './supabase';

export interface StageWrite {
  id: string; lead_id: string; business: string | null; from: number | null; to: number; tag: string;
  created_at: string; notion_at: string | null; error: string | null; tries: number; skipped: string | null;
}
export interface StageTags { on: boolean; last_run_at: string | null; last_result: string | null; tagged: number; due: number; writes: StageWrite[] }

/** Same list and order as the SQL (lead_last_tag) and _shared/stage_tags_text.ts. */
export const TAG_LIST: [string, number, string][] = [
  ['[REPLIED]', 6, 'any reply that isn\'t a no'], ['[INTERESTED]', 7, 'asked for ideas, examples, pricing or details'],
  ['[CALL OWED]', 8, 'asked for a call or gave a number, or missed a booked call'], ['[CALL BOOKED]', 9, 'a call is on the calendar'],
  ['[PROPOSAL SENT]', 10, 'quote or proposal sent'], ['[AGREED]', 11, 'price and scope agreed'],
  ['[NO REPLY]', 5, 'followed up, nothing back'], ['[LOST]', 0, 'said no or unsubscribed'],
];

export async function fetchStageTags(): Promise<StageTags | null> {
  const { data, error } = await supabase.rpc('stage_tags_page');
  return error || !data ? null : (data as StageTags);
}

export async function setStageTags(on: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('cc_switch_set', { k: 'stage_from_tags', enabled: on });
  return error ? (/OWNER_ONLY/.test(error.message) ? 'Only Zuhayr can change this.' : error.message) : null;
}

/** Any autopilot_switches row (0059), e.g. the F57 reminders. Owner only. */
export async function setSwitch(k: string, on: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('cc_switch_set', { k, enabled: on });
  return error ? (/OWNER_ONLY/.test(error.message) ? 'Only Zuhayr can change this.' : error.message) : null;
}
