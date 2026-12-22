// F65 (0077): health check rules. Pure (no database, no network) so deno tests cover them.
//
//   checkAll(inputs)        each check → ok | bad | unknown, with a short detail line
//   advance(prev, obs, at)  the next health_checks row and whether it wants a broken / fixed push
//   pushText(bad, fixed)    ONE push for the whole run
//
// Push rules: a check must be red twice in a row (two 15-minute runs) before it pushes; then at most
// once per 6 hours while it stays red. A check that pushed sends one "fixed" push when it goes green.
// Nothing pushes from midnight to 7 AM Central; a fix overnight is told at the first run after 7 AM.

export type State = 'ok' | 'bad' | 'unknown';
export type Key = 'notion' | 'brain' | 'helper' | 'slack' | 'scanner' | 'agents' | 'calendar';
export const LABELS: Record<Key, string> = {
  notion: 'Notion sync', brain: 'Brain sync', helper: 'Remote helper', slack: 'Slack',
  scanner: 'Booking scanner', agents: 'Agents', calendar: 'Calendar export',
};
export const KEYS = Object.keys(LABELS) as Key[];

export interface Inputs {
  now: string;
  notion: { last_ok: string | null; last_error: string | null };
  brain: { beat_at: string | null };
  calendar: { as_of: string | null };
  helper: { status_at: string | null; late: { label: string; helper_at: string }[] };
  slack: { at: string; ok: boolean }[];
  scanner: { last_report_at: string | null; active: boolean; state: string | null; last_run: string | null; next_run: string | null } | null;
  agents: { name: string; active: boolean; state: string | null; last_run: string | null; next_run?: string | null; stuck?: boolean }[];
}
export interface Obs { state: State; detail: string | null }
export interface Row {
  key: Key; label: string; state: State; detail: string | null; since: string;
  fails: number; alerted: boolean; alerted_at: string | null; checked_at: string;
}

const MIN = 60e3, HOUR = 3600e3;
const t = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);

/** Hour of the day in Central (0–23). */
export function centralHour(at: number): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(at));
}
/** Pushes and the "waking hours" checks: 7 AM to midnight Central. */
export const waking = (at: number, from = 7) => centralHour(at) >= from;

/** Start of today's waking window (from:00 Central), as ms. */
function windowStart(at: number, from: number): number {
  const d = new Date(at);
  const minutes = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', minute: 'numeric' }).format(d));
  return at - (centralHour(at) - from) * HOUR - minutes * MIN - d.getUTCSeconds() * 1000 - d.getUTCMilliseconds();
}

/** Minutes since `last`, counted from the start of today's window (so 7:05 AM isn't "7 h behind"). */
function staleMin(last: number, at: number, from: number): number {
  return (at - Math.max(last, windowStart(at, from))) / MIN;
}

const ago = (ms: number) => {
  const m = Math.max(0, Math.round(ms / MIN));
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}` : `${Math.floor(m / 1440)}d`;
};

/** A "last ran at" check that only counts in waking hours. */
function freshness(last: string | null, at: number, limitMin: number, from: number, what: string): Obs {
  if (!last || isNaN(t(last))) return { state: 'unknown', detail: 'No data yet' };
  if (!waking(at, from)) return { state: 'ok', detail: `Quiet hours · last ${ago(at - t(last))} ago` };
  return staleMin(t(last), at, from) > limitMin
    ? { state: 'bad', detail: `${what} ${ago(at - t(last))} ago` }
    : { state: 'ok', detail: `${what} ${ago(at - t(last))} ago` };
}

export function checkAll(i: Inputs): Record<Key, Obs> {
  const at = t(i.now);
  return {
    notion: notion(i, at), brain: freshness(i.brain.beat_at, at, 75, 7, 'Last run'),
    helper: helper(i, at), slack: slack(i), scanner: scanner(i, at), agents: agents(i, at),
    calendar: freshness(i.calendar.as_of, at, 180, 7, 'File written'),
  };
}

function notion(i: Inputs, at: number): Obs {
  if (i.notion.last_error) return { state: 'bad', detail: i.notion.last_error.slice(0, 200) };
  return freshness(i.notion.last_ok, at, 20, 7, 'Last good run');
}

function helper(i: Inputs, at: number): Obs {
  const late = i.helper.late ?? [];
  if (late.length) return { state: 'bad', detail: `${late.length === 1 ? late[0].label : late.length + ' presses'} not picked up ${ago(at - t(late[0].helper_at))} after the helper run` };
  // The helper runs at :07, 8 AM–11 PM, so its window starts at 8.
  return freshness(i.helper.status_at, at, 120, 8, 'Last status');
}

/** Rows a few seconds apart are one sync run; red when the last 2 runs each logged an error. */
function slack(i: Inputs): Obs {
  const runs: boolean[] = []; // per run: had an error
  let lastAt = NaN;
  for (const r of i.slack ?? []) { // newest first
    const a = t(r.at);
    if (!runs.length || lastAt - a > 90e3) runs.push(!r.ok);
    else if (!r.ok) runs[runs.length - 1] = true;
    lastAt = a;
  }
  if (!runs.length) return { state: 'unknown', detail: 'No runs in 24h' };
  if (runs.length >= 2 && runs[0] && runs[1]) return { state: 'bad', detail: 'Errors in the last 2 runs' };
  return { state: 'ok', detail: runs[0] ? 'Error in the last run' : 'Last run OK' };
}

function scanner(i: Inputs, at: number): Obs {
  const s = i.scanner;
  if (!s || !s.active || s.state === 'paused') return { state: 'unknown', detail: s ? 'Paused' : 'Not set up' };
  const due = t(s.next_run);
  if (isNaN(due)) return { state: 'unknown', detail: 'No schedule from the helper' };
  const last = t(s.last_report_at);
  if (at > due + 2 * HOUR && !(last >= due)) return { state: 'bad', detail: `No report since its ${ago(at - due)} ago run` };
  return { state: 'ok', detail: isNaN(last) ? 'No report yet' : `Last report ${ago(at - last)} ago` };
}

/** F71 (0083): an agent we expect to run: active, not paused, with a next run on its schedule. A next
 *  run more than 36 h in the past is a schedule that stopped (retired agent), so it doesn't count.
 *  Same rule as scheduled() in src/lib/agentwords.ts (the board's grey "Not scheduled"). */
export function expected(a: Inputs['agents'][number], at: number): boolean {
  const n = t(a.next_run);
  return a.active && a.state !== 'paused' && !isNaN(n) && n > at - 36 * HOUR;
}

function agents(i: Inputs, at: number): Obs {
  const live = (i.agents ?? []).filter((a) => a.active && a.state !== 'paused');
  if (!live.length) return { state: 'unknown', detail: 'No agent status yet' };
  // F70 (0082): stuck = its latest run still 'running' with no progress file for 45 minutes. A stuck
  // run is broken right now, scheduled or not.
  const on = live.filter((a) => expected(a, at) || a.stuck);
  const idle = live.length - on.length;
  const rest = idle ? ` · ${idle} not scheduled` : '';
  if (!on.length) return { state: 'unknown', detail: `No agent scheduled${rest}` };
  const bad = on.filter((a) => a.stuck || a.state === 'failed' || !a.last_run || at - t(a.last_run) > 36 * HOUR);
  if (!bad.length) return { state: 'ok', detail: `${on.length} scheduled, all OK${rest}` };
  return { state: 'bad', detail: bad.map((a) => `${a.name} ${a.stuck ? 'stuck' : a.state === 'failed' ? 'failed' : a.last_run ? 'quiet ' + ago(at - t(a.last_run)) : 'never ran'}`).join(', ').slice(0, 300) };
}

/** The next row for one check, and which push (if any) it wants. */
export function advance(prev: Row | null, key: Key, obs: Obs, now: string): { row: Row; push: 'bad' | 'fixed' | null } {
  const at = t(now);
  const p: Row = prev ?? { key, label: LABELS[key], state: 'unknown', detail: null, since: now, fails: 0, alerted: false, alerted_at: null, checked_at: now };
  const row: Row = { ...p, key, label: LABELS[key], state: obs.state, detail: obs.detail, checked_at: now,
    since: p.state === obs.state ? p.since : now };
  let push: 'bad' | 'fixed' | null = null;
  if (obs.state === 'bad') {
    row.fails = p.fails + 1;
    const cool = !p.alerted_at || at - t(p.alerted_at) >= 6 * HOUR;
    if (row.fails >= 2 && cool && waking(at)) { push = 'bad'; row.alerted = true; row.alerted_at = now; }
  } else {
    row.fails = 0;
    // Fixed: only for a check that told Zuhayr it broke, and only in waking hours (else next morning).
    if (obs.state === 'ok' && p.alerted && waking(at)) { push = 'fixed'; row.alerted = false; }
  }
  return { row, push };
}

/** ONE push for the run. null when nothing to say. */
export function pushText(bad: Row[], fixed: Row[]): { title: string; body: string } | null {
  if (bad.length) {
    const title = bad.length === 1 ? `Broken: ${bad[0].label}` : `${bad.length} things broken`;
    const body = [...bad.map((r) => `${r.label}: ${r.detail ?? 'red'}`), ...(fixed.length ? [`Fixed: ${fixed.map((r) => r.label).join(', ')}`] : [])].join('. ');
    return { title, body: body.slice(0, 300) };
  }
  if (fixed.length) return { title: `Fixed: ${fixed.map((r) => r.label).join(', ')}`, body: 'Working again.' };
  return null;
}
