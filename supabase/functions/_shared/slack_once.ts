// Slack posts go out once, even when several sweeps run at the same moment (12/13 8:00 PM: every
// open ICF job posted 4-5 times in the same second). See 0073_slack_once.sql for why sweeps overlap.
//
//   sendOnce()       claim first (a conditional update that only one run can win), then send;
//                    if Slack refuses, give the claim back so the next run tries again.
//   withLease()      one slackSweep at a time (slack_lock_take / slack_lock_drop, 0073).
//   pickDuplicates() the one-time #tickets cleanup (slack-dedupe): which bot posts to delete.
// No database or Slack calls in here, so the rules can be tested (slack_once_test.ts).

export type SlackRes = { ok: boolean; channel?: string; ts?: string; error?: string };

export type SendOnce = {
  /** Conditional update (… where posted_at is null returning id). true = this run won. */
  claim: () => Promise<boolean>;
  send: () => Promise<SlackRes>;
  /** Undo the claim (Slack refused or threw). */
  release: () => Promise<void>;
  /** Store the post id after a good send (optional). */
  save?: (res: SlackRes) => Promise<void>;
};

/** 'sent' | 'taken' (another run has it) | 'failed' (Slack said no; claim given back). */
export async function sendOnce(d: SendOnce): Promise<'sent' | 'taken' | 'failed'> {
  if (!(await d.claim())) return 'taken';
  let res: SlackRes;
  try { res = await d.send(); } catch (e) { await d.release(); throw e; }
  if (!res.ok) { await d.release(); return 'failed'; }
  if (d.save) await d.save(res);
  return 'sent';
}

export type Lease = {
  take: () => Promise<{ ok: boolean; missing?: boolean }>;
  drop: () => Promise<void>;
};

/**
 * Runs fn while holding the lease. null when another run holds it (skip this sweep).
 * missing = the lease functions aren't there yet (functions deploy before 0073 runs): run
 * without it; the per-post claims in sendOnce still stop duplicate posts.
 */
export async function withLease<T>(lease: Lease, fn: () => Promise<T>): Promise<T | null> {
  const got = await lease.take();
  if (!got.ok && !got.missing) return null;
  try { return await fn(); }
  finally { if (got.ok) await lease.drop().catch(() => {}); }
}

// ---------------------------------------------------------------- one-time #tickets cleanup

// deno-lint-ignore no-explicit-any
export type SlackMessage = { ts: string; text?: string; bot_id?: string; user?: string; subtype?: string; blocks?: any[] };

/**
 * What makes two posts "the same job": the first section block (title + Shoot/Edit lines). It stays
 * the same when the post is updated to "Taken" (takenBlocks keeps it) or by a Grab in Slack, while
 * the plain text changes ("Grabbed by …"). Falls back to the text.
 */
export function messageKey(m: SlackMessage): string {
  const sec = (m.blocks ?? []).find((b) => b?.type === 'section' && typeof b?.text?.text === 'string');
  return (sec?.text?.text ?? m.text ?? '').trim();
}

/**
 * Bot posts to delete: within each group of OUR bot's posts with the same key, keep every post a
 * ticket points to (tickets.slack_ts); if none does, keep the oldest. Delete the rest. Never a post
 * by anyone else, never a referenced post, never a post that has no copy.
 */
export function pickDuplicates(messages: SlackMessage[], botId: string, referenced: Set<string>): { ts: string; key: string }[] {
  const groups = new Map<string, SlackMessage[]>();
  for (const m of messages) {
    if (!botId || m.bot_id !== botId || !m.ts) continue;
    const key = messageKey(m);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const out: { ts: string; key: string }[] = [];
  for (const [key, ms] of groups) {
    if (ms.length < 2) continue;
    const sorted = [...ms].sort((a, b) => Number(a.ts) - Number(b.ts));
    const keep = new Set(sorted.filter((m) => referenced.has(m.ts)).map((m) => m.ts));
    if (!keep.size) keep.add(sorted[0].ts);
    for (const m of sorted) if (!keep.has(m.ts)) out.push({ ts: m.ts, key });
  }
  return out;
}
