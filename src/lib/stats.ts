// Stats (F58, 0069): Zuhayr's numbers page. stats_board(p) is the one call; see the migration for
// where each number comes from. Money keys are missing (not zero) for Huzaifa without partner_money.
import { supabase } from './supabase';
import { remember } from './offline';

export type PeriodKind = 'week' | 'month' | 'quarter' | 'year' | 'custom';
export interface Period { period: PeriodKind; from?: string; to?: string }

/** One window: this period is w[7], the one before w[6], oldest w[0]. Money keys are absent without money. */
export interface StWindow {
  i: number; from: string; to: string;
  // money
  booked?: number; collected?: number; won_value?: number; lost_value?: number; avg_quote?: number | null; avg_won?: number | null;
  avg_job?: number | null; lead_cost?: number; crew_cost?: number; crew_paid?: number; crew_owed?: number; profit?: number;
  margin?: number | null; rate?: number | null; mrr?: number; job_cost?: number | null;
  // counts
  won: number; lost: number; quoted: number; close_days: number | null; win_rate: number | null;
  hours: number; retainers: number;
  researched: number; contacted: number; replied: number; q_cohort: number; won_cohort: number; reply_rate: number | null;
  won_clients: number; repeat_clients: number; repeat_pct: number | null;
  shoots: number; delivered: number; with_due: number; on_time: number | null; s2d: number | null;
}

export interface StValueRow { name: string; value: number; jobs: number; repeat?: boolean }
export interface StFunnelRow { name: string; researched: number; contacted: number; replied: number; quoted: number; won: number }
export interface StRateRow { name: string; jobs: number; value: number; hours: number; rate: number | null; list: number | null }
export interface StCrewRow { person_id: string; name: string; shifts: number; hours: number }
export interface StOwedRow { id: string; client: string; owed: number; pay_status: string; pay_due: string | null; late: number }

export interface StatsBoard {
  v: 1; kind: PeriodKind; from: string; to: string; today: string;
  money: boolean; owner: boolean; goal_month: number | null;
  w: StWindow[];
  lists: {
    agents: StFunnelRow[]; channels: StFunnelRow[]; lost_reasons: { reason: string; n: number }[]; crew: StCrewRow[];
    by_service?: StValueRow[]; by_source?: StValueRow[]; top_clients?: StValueRow[]; rate_service?: StRateRow[];
  };
  now: {
    followups: { due: number; overdue: number };
    open_quotes: { n: number; value?: number };
    win_rate_180: number | null;
    grey: { n: number; oldest_at: string | null };
    edits_overdue: number; upcoming: number; next7: number; no_crew_7d: number;
    outstanding?: { total: number; count: number; a30: number; a60: number; a90: number; rows: StOwedRow[] };
    retainers_due?: number; projected?: number; goal?: number;
  };
}

const key = (p: Period) => 'stats-' + p.period + (p.period === 'custom' ? `-${p.from}-${p.to}` : '');

/** Ask the server; the last copy on this phone when offline. null when neither works. */
export async function fetchStats(p: Period): Promise<{ data: StatsBoard | null; error: string | null }> {
  const { data, error } = await supabase.rpc('stats_board', { p });
  if (error && /BAD_PERIOD/.test(error.message)) return { data: null, error: 'Pick a start and end date (up to 2 years).' };
  const got = await remember<StatsBoard | null>(key(p), error || !data ? null : (data as StatsBoard), null);
  return { data: got, error: got ? null : error ? "Stats didn't load." : null };
}

/** Owner: the monthly revenue goal (Cockpit's gauge uses it too). Returns an error message or null. */
export async function saveGoal(goal: number): Promise<string | null> {
  const { error } = await supabase.rpc('stats_goal_set', { goal });
  if (!error) return null;
  return /BAD_GOAL/.test(error.message) ? 'Goal must be between $100 and $10,000,000.' : error.message;
}
