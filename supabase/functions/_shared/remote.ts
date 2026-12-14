// Remote control (0052): the result lines Zuhayr sees under each button. Pure, so it is unit
// tested (remote_test.ts). The work itself is in remote/index.ts.

export const NO_TOKEN = 'Add GH_DISPATCH_TOKEN to make this instant.';

/** Make MEGA folders now: n shoots queued; dispatched (ok / failed status) or no token. */
export function megaResult(queued: number, dispatch: 'ok' | 'no-token' | number): string {
  const q = queued ? `${queued} ${queued === 1 ? 'shoot' : 'shoots'} queued. ` : 'Nothing new to queue. ';
  if (dispatch === 'ok') return q + 'Sorter started; folders show in a few minutes.';
  if (dispatch === 'no-token') return q + `Folders go at the next sorter run (~2 h). ${NO_TOKEN}`;
  return q + `GitHub said ${dispatch}, so folders go at the next sorter run (~2 h).`;
}

/** Sync brain now. */
export function brainResult(dispatch: 'ok' | 'no-token' | number): string {
  if (dispatch === 'ok') return 'Brain sync started; Office and Command update in about a minute.';
  if (dispatch === 'no-token') return `Brain syncs at its next hourly run (:17). ${NO_TOKEN}`;
  return `GitHub said ${dispatch}. Brain syncs at its next hourly run (:17).`;
}

/** Sync Notion now: runSync()'s steps → one line. Steps that failed are named. */
export function syncResult(out: Record<string, string>): { ok: boolean; text: string } {
  const bad = Object.entries(out).filter(([, v]) => /^error/.test(v)).map(([k]) => k);
  const shoots = (out.shoots ?? '').split(':')[0];
  const text = [bad.length ? `${bad.length} ${bad.length === 1 ? 'step' : 'steps'} failed: ${bad.join(', ')}.` : 'Synced.',
    shoots && !/^error/.test(shoots) ? `Shoots: ${shoots}.` : null].filter(Boolean).join(' ');
  return { ok: !bad.length, text };
}

/** Health: which secrets are missing, and the sync sources with an error. */
export function healthResult(checks: Record<string, string>, sync: { source: string; last_error: string | null }[]): { ok: boolean; text: string } {
  const missing = Object.entries(checks).filter(([, v]) => v !== 'ok' && v !== 'set').map(([k]) => k);
  const errs = sync.filter((s) => s.last_error).map((s) => s.source);
  const parts = [missing.length ? `Needs a look: ${missing.join(', ')}.` : null, errs.length ? `Sync errors: ${errs.join(', ')}.` : null].filter(Boolean);
  // A missing GH_DISPATCH_TOKEN only makes buttons slower; it isn't a failure.
  const hard = missing.filter((k) => k !== 'GH_DISPATCH_TOKEN');
  return { ok: !hard.length && !errs.length, text: parts.join(' ') || 'All good.' };
}

/** Sync leads now (0054): syncLeads()'s line ("changed: 3 lead(s), 0 dropped, …") or its error. */
export function leadsResult(out: string): string {
  if (/^error/.test(out)) {
    const m = out.replace(/^error:\s*/, '');
    return /Leads not shared/.test(m) ? 'Needs setup: share Notion Leads with the CrewHub connection.' : `Didn't sync: ${m}`;
  }
  const n = /(\d+) lead/.exec(out)?.[1] ?? '0';
  return `Leads synced. ${n} ${n === '1' ? 'lead' : 'leads'} ${/^full/.test(out) ? 'read in full' : 'changed'}.`;
}
