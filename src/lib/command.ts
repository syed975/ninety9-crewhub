// Command in Slate (0034): Zuhayr's command view. One call, command_center(), returns the
// whole payload (see command-types.ts); a saved copy gives an instant first paint (same
// pattern as Home). The four writes are owner-only RPCs; brain-sync and Deal Desk carry them
// on. Nothing here talks to Notion or GitHub.
import { supabase } from './supabase';
import { peek, remember } from './offline';
import type { CommandCenter } from './command-types';

export type { CommandCenter } from './command-types';

const KEY = 'command_center';
let mem: { data: CommandCenter; got: number } | null = null;

/** The last copy (memory, then this device), for the first paint. */
export async function savedCommand(): Promise<CommandCenter | null> {
  return mem?.data ?? peek<CommandCenter>(KEY);
}

/** True when the copy in memory is under `ms` old. */
export const commandIsFresh = (ms = 5000) => !!mem && Date.now() - mem.got < ms;

/** Ask the server. null when offline, not the owner, or the call failed (the saved copy stays). */
export async function fetchCommand(): Promise<CommandCenter | null> {
  const { data, error } = await supabase.rpc('command_center');
  if (error || !data) return null;
  mem = { data: data as CommandCenter, got: Date.now() };
  await remember(KEY, mem.data, null);
  return mem.data;
}

const fail = (e: { message: string } | null) => (e ? e.message : null);

/** Answer a decision: an option label (or 'Other' with a note). choice null puts it back to waiting. */
export async function ccDecide(id: string, choice: string | null, note = ''): Promise<string | null> {
  const { error } = await supabase.rpc('cc_decide', { id, choice, note });
  return fail(error);
}

/** Tick (or untick) one of Zuhayr's tasks or personal to-dos by its key. */
export async function ccTaskDone(id: string, done: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('cc_task_done', { id, done });
  return fail(error);
}

/** "Got it": the money for this deal landed. Deal Desk marks it paid in Notion on its next run. */
export async function ccDealPaid(leadId: string): Promise<string | null> {
  const { error } = await supabase.rpc('cc_deal_paid', { lead_id: leadId });
  return fail(error);
}

/** Add a personal to-do. Returns its task key, or an error message. */
export async function ccPersonalTodo(text: string): Promise<{ key: string | null; error: string | null }> {
  const t = text.trim();
  if (!t) return { key: null, error: 'Type a to-do first.' };
  const { data, error } = await supabase.rpc('cc_personal_todo', { text: t });
  return { key: error ? null : (data as string), error: fail(error) };
}
