// Agents board words and rules (F70). Pure (no DOM, no Supabase) so tests/home can run them in Deno.
export type WinKind = 'email_sent' | 'lead_found' | 'reply' | 'meeting_booked' | 'deal_won' | 'followup' | 'post' | 'research' | 'other';
export type RunState = 'running' | 'waiting' | 'done' | 'failed' | 'idle' | 'stuck';
export type Counts = Partial<Record<WinKind, number>>;
export interface Value { found: number; replied: number; meetings: number; won: number; booked?: number; collected?: number }

export interface BoardAgent {
  id: string; key: string; label: string; name: string; paused: boolean; state: RunState | null;
  run: string | null; step: string | null; done: number | null; total: number | null; needs: string | null; error: string | null;
  started_at: string | null; updated_at: string | null; next_run: string | null; last_run: string | null; last_result: string | null;
  asks: number; queue: number; today: Counts; week: Counts; avg7: number;
  value: { week: Value; month: Value; all: Value };
}
export interface Board {
  now: string; today: string; money: boolean; reported: boolean; needs: number;
  totals: { today: Counts; week: Counts }; agents: BoardAgent[];
}
export interface LogEntry { at: string; state: RunState; step?: string; needs?: string; error?: string; done?: number; total?: number }
export interface DetailRun { run: string; state: RunState; step: string | null; done: number | null; total: number | null; needs: string | null; error: string | null;
  started_at: string; updated_at: string; next_run: string | null; log: LogEntry[] }
export interface Win { kind: WinKind; count: number; label: string; at: string; run: string }
export interface Detail { id: string; today: string; runs: DetailRun[]; wins: Win[]; per_day: { day: string; n: number }[] }


/** Plural words per win kind; order = how totals read ("42 emails sent · 6 replies · ..."). */
export const KIND_WORDS: [WinKind, string, string, string][] = [
  // kind, one, many, short (for a card: "14 sent")
  ['email_sent', 'email sent', 'emails sent', 'sent'],
  ['reply', 'reply', 'replies', 'replies'],
  ['meeting_booked', 'meeting booked', 'meetings booked', 'meetings'],
  ['deal_won', 'deal won', 'deals won', 'won'],
  ['lead_found', 'lead found', 'leads found', 'leads'],
  ['followup', 'follow-up', 'follow-ups', 'follow-ups'],
  ['research', 'research task', 'research tasks', 'research'],
  ['post', 'post', 'posts', 'posts'],
  ['other', 'other win', 'other wins', 'other'],
];

/** "42 emails sent · 6 replies · 1 deal won", or null when nothing. */
export function countsLine(c: Counts, short = false): string | null {
  const parts = KIND_WORDS.filter(([k]) => (c[k] ?? 0) > 0)
    .map(([k, one, many, sh]) => `${c[k]} ${short ? sh : c[k] === 1 ? one : many}`);
  return parts.length ? parts.join(short ? ', ' : ' · ') : null;
}
export const total = (c: Counts) => Object.values(c).reduce((a, n) => a + (n ?? 0), 0);

export type Col = 'running' | 'waiting' | 'next' | 'done' | 'failed';
/** Which board column an agent sits in. */
export function columnOf(a: BoardAgent, today: string): Col {
  if (a.paused) return 'next';
  if (a.state === 'failed' || a.state === 'stuck') return 'failed';
  if (a.state === 'waiting') return 'waiting';
  if (a.state === 'running') return 'running';
  const at = a.updated_at ? new Date(a.updated_at).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }) : null;
  if ((a.state === 'done' || a.state === 'idle') && at === today) return 'done';
  return 'next';
}

/** F71: an agent we expect to run: not paused, with a next run on its schedule (one more than 36 h in
 *  the past is a schedule that stopped). Others show grey "Not scheduled" in Up next, below the rest.
 *  Same rule as expected() in supabase/functions/_shared/health_rules.ts (Health → Agents). */
export function scheduled(a: Pick<BoardAgent, 'paused' | 'next_run'>, now = Date.now()): boolean {
  const n = a.next_run ? Date.parse(a.next_run) : NaN;
  return !a.paused && !isNaN(n) && n > now - 36 * 3600e3;
}

/** "Above usual" / "Below usual" / "About usual" from today's wins vs the 7-day daily average. null without history. */
export function usualHint(today: number, avg7: number): string | null {
  if (!avg7) return null;
  const avg = Math.round(avg7 * 10) / 10;
  if (today >= avg * 1.25) return `Above usual (${avg} a day)`;
  if (today <= avg * 0.75) return `Below usual (${avg} a day)`;
  return `About usual (${avg} a day)`;
}

/** Header line: "3 running · 1 needs you · 1 failed" (parts with 0 left out), or a quiet line. */
export function boardLine(running: number, needs: number, failed: number): string {
  const p = [running ? `${running} running` : null, needs ? `${needs} need${needs === 1 ? 's' : ''} you` : null, failed ? `${failed} failed` : null].filter(Boolean);
  return p.length ? p.join(' · ') : 'All quiet';
}
