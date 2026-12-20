// F67 (0079): crew reminders and the Sunday scorecard, Zuhayr's view. One call: the four Autopilot
// switches and the crew pushes due from 6 h ago to 36 h ahead, with the exact text each person gets.
import { supabase } from './supabase';

export type CrKey = 'crew_call' | 'raw_nudge' | 'edit_nudge' | 'sunday_scorecard';
export interface CrSwitch { key: CrKey; enabled: boolean; last_run_at: string | null; last_result: string | null }
export interface CrPush { at: string; kind: Exclude<CrKey, 'sunday_scorecard'>; who: string | null; title: string; body: string; link: string; sent: boolean; off: boolean }
export interface CrPanel { switches: CrSwitch[]; next: CrPush[] }

/** Names and what each switch does (shown until it has run once). */
export const CR_INFO: Record<CrKey, { name: string; what: string; tag: string }> = {
  crew_call: { name: 'Crew call time', what: '2 h before call time, to everyone on the shoot. Calls before 8 AM go at 9 PM the night before', tag: 'Call time' },
  raw_nudge: { name: 'Raw upload nudge', what: "11 PM on the shoot day if raws aren't uploaded, once more at 10 AM", tag: 'Raws' },
  edit_nudge: { name: 'Edit due nudge', what: 'Editor gets it at 10 AM the day before and on the due date', tag: 'Edit due' },
  sunday_scorecard: { name: 'Sunday scorecard', what: 'Sunday 6 PM, to you only: the week, the month against the goal, pipeline and the 3 biggest moves', tag: 'Scorecard' },
};

/** null when it failed (or the server is before 0079). */
export async function crewReminders(): Promise<CrPanel | null> {
  const { data, error } = await supabase.rpc('crew_reminders_panel');
  return error || !data ? null : (data as CrPanel);
}
