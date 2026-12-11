// Edit versions (0028 review history): every "Sent for review" is a new round, v1, v2, ...
// Approve and Request changes belong to the round sent just before them. Worked out from
// edit_reviews rows, nothing stored. No imports, so it can be unit tested (tests/outbox).

export interface ReviewLite { id: string; edit_id: string; decision: 'sent' | 'approved' | 'changes'; at: string }

export interface Versions {
  current: number;           // rounds sent so far (0 = never sent)
  approved: number | null;   // the round that was approved
  of: Map<string, number>;   // review row id -> its round
}

/** Rounds for one edit's review rows (any order). */
export function versionsOf<T extends ReviewLite>(rows: T[]): Versions {
  const sorted = [...rows].sort((a, b) => a.at.localeCompare(b.at) || (a.decision === 'sent' ? -1 : 1));
  const of = new Map<string, number>();
  let current = 0;
  let approved: number | null = null;
  for (const r of sorted) {
    if (r.decision === 'sent') current++;
    const v = Math.max(current, 1); // a review with no send before it (old data) counts as v1
    of.set(r.id, v);
    if (r.decision === 'approved') approved = v;
  }
  return { current, approved, of };
}
