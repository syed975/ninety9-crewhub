// Research (F43, 0059): how the research agents' leads turn out. research_stats() is the one
// call: leads added per agent per day (14 days), by niche and source with how many reached
// Contacted / Replied / Quoted / Booked, cost per booked lead (Zuhayr only), best niche this
// month and dead niches. Huzaifa gets it without money (the server leaves cost out).
import { supabase } from './supabase';
import { remember } from './offline';

export interface RsRow { name: string; leads: number; contacted: number; replied: number; quoted: number; booked: number; cost: number | null; per_booked: number | null }
export interface Research {
  money: boolean; days: number; today: string;
  totals: { leads: number; contacted: number; replied: number; quoted: number; booked: number; cost: number | null };
  per_day: { days: string[]; agents: { agent: string; total: number; counts: number[] }[] };
  niches: RsRow[]; sources: RsRow[];
  best: { name: string; leads: number; replied: number; booked: number } | null; best_line: string;
  dead: { name: string; leads: number }[]; dead_line: string;
}

/** null when it failed and nothing is saved on this phone. */
export async function fetchResearch(days = 90): Promise<Research | null> {
  const { data, error } = await supabase.rpc('research_stats', { days });
  return remember<Research | null>('research-' + days, error || !data ? null : (data as Research), null);
}

/** "12%" of a part, or "—" when there's nothing to divide by. */
export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((100 * part) / whole) + '%' : '—');
