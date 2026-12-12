import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { brainResult, healthResult, leadsResult, megaResult, syncResult } from './remote.ts';

Deno.test('mega: no token says when folders go', () => {
  assertEquals(megaResult(2, 'no-token'), '2 shoots queued. Folders go at the next sorter run (~2 h). Add GH_DISPATCH_TOKEN to make this instant.');
  assertEquals(megaResult(0, 'ok'), 'Nothing new to queue. Sorter started; folders show in a few minutes.');
  assertEquals(megaResult(1, 422), '1 shoot queued. GitHub said 422, so folders go at the next sorter run (~2 h).');
});

Deno.test('brain: token or not', () => {
  assertEquals(brainResult('no-token'), 'Brain syncs at its next hourly run (:17). Add GH_DISPATCH_TOKEN to make this instant.');
});

Deno.test('sync: failed steps are named', () => {
  assertEquals(syncResult({ shoots: '3 page(s): a; b', leads: 'error: x', mega: 'error: y' }), { ok: false, text: '2 steps failed: leads, mega. Shoots: 3 page(s).' });
  assertEquals(syncResult({ shoots: '0 page(s)' }), { ok: true, text: 'Synced. Shoots: 0 page(s).' });
});

Deno.test('health: a missing dispatch token is not a failure', () => {
  assertEquals(healthResult({ database: 'ok', NOTION_TOKEN: 'set', GH_DISPATCH_TOKEN: 'missing' }, []), { ok: true, text: 'Needs a look: GH_DISPATCH_TOKEN.' });
  assertEquals(healthResult({ database: 'ok' }, [{ source: 'mega', last_error: 'x' }]), { ok: false, text: 'Sync errors: mega.' });
});

Deno.test('leads: counts, setup and errors in plain words', () => {
  assertEquals(leadsResult('changed: 3 lead(s), 0 dropped, 0 paid mark(s) cleared'), 'Leads synced. 3 leads changed.');
  assertEquals(leadsResult('full: 1 lead(s), 2 dropped, 0 paid mark(s) cleared'), 'Leads synced. 1 lead read in full.');
  assertEquals(leadsResult('error: Leads not shared with the CrewHub Notion connection'), 'Needs setup: share Notion Leads with the CrewHub connection.');
  assertEquals(leadsResult('error: Notion 502'), "Didn't sync: Notion 502");
});
