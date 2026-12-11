// deno test — sync steps that log only failures must clear their error on the next good run (F20).
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { step, type StepLog } from './sync_step.ts';

/** A fake sync_state: source → last_error. */
function fakeLog(): StepLog & { state: Map<string, string | null> } {
  const state = new Map<string, string | null>();
  return {
    state,
    fail: (s, m) => { state.set(s, m); return Promise.resolve(); },
    ok: (s) => { if (state.has(s)) state.set(s, null); return Promise.resolve(); },
  };
}

Deno.test('step: an error is logged, the next good run clears it (claims header dot)', async () => {
  const log = fakeLog();
  const out: Record<string, string> = {};
  await step(out, 'claims', 'claims', () => Promise.reject(new Error('Could not embed because more than one relationship was found')), log);
  assertEquals(out.claims, 'error: Could not embed because more than one relationship was found');
  assertEquals(log.state.get('claims'), out.claims);
  await step(out, 'claims', 'claims', () => Promise.resolve('claims told 0, decided 0'), log);
  assertEquals(out.claims, 'claims told 0, decided 0');
  assertEquals(log.state.get('claims'), null);
});

Deno.test('step: a good run never logs a failure', async () => {
  const out: Record<string, string> = {};
  const failures: string[] = [];
  const log: StepLog = { fail: (s) => { failures.push(s); return Promise.resolve(); }, ok: () => Promise.resolve() };
  await step(out, 'gear', 'gear', () => Promise.resolve('gear: 0 overdue'), log);
  assertEquals([out.gear, failures], ['gear: 0 overdue', []]);
});
