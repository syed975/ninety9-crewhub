import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { firedFrom, isHelperKind, runnerRequest, syncEvent } from './remote_fire.ts';
import { brainDispatchRequest } from './sales_desk.ts';

const URL_OK = 'https://api.anthropic.com/v1/claude_code/routines/trig_01E9xHTa7oE6keCTvtPgr5MT/fire';
const press = { v: 1, id: '00000000-0000-0000-0000-000000000001', kind: 'run', target: 'deal', agents: ['Deal Desk'] };

Deno.test('runner: one POST with the press as text, the token only in the header', () => {
  const [url, init] = runnerRequest(URL_OK, 'tok', press)!;
  assertEquals(url, URL_OK);
  const hd = init.headers as Record<string, string>;
  assertEquals(hd.Authorization, 'Bearer tok');
  assertEquals(hd['anthropic-beta'], 'experimental-cc-routine-2026-04-01');
  assertEquals(hd['anthropic-version'], '2023-06-01');
  assertEquals(JSON.parse(JSON.parse(String(init.body)).text), press);
  assertEquals(String(init.body).includes('tok'), false);
});

Deno.test('runner: missing secrets or another URL = not connected', () => {
  assertEquals(runnerRequest(undefined, 'tok', press), null);
  assertEquals(runnerRequest(URL_OK, '', press), null);
  assertEquals(runnerRequest('https://evil.example/v1/claude_code/routines/x/fire', 'tok', press), null);
  assertEquals(runnerRequest('http://api.anthropic.com/v1/claude_code/routines/x/fire', 'tok', press), null);
});

Deno.test('runner answer: picked with the run link, or failed with why', () => {
  assertEquals(firedFrom(200, { claude_code_session_url: 'https://claude.ai/code/session_1' }), { ok: true, session_url: 'https://claude.ai/code/session_1', error: null });
  assertEquals(firedFrom(201, {}), { ok: true, session_url: null, error: null });
  assertEquals(firedFrom(200, { claude_code_session_url: 'javascript:alert(1)' }).session_url, null);
  assertEquals(firedFrom(429, { error: { message: 'rate limited' } }), { ok: false, session_url: null, error: 'The runner said 429: rate limited. Press again to retry.' });
  assertEquals(firedFrom(500, null).ok, false);
});

Deno.test('F55: a drop goes to the runner at once, never to the hourly helper', () => {
  assertEquals(isHelperKind('drop'), false);
  assertEquals(isHelperKind('run'), true);
  assertEquals(isHelperKind('pause'), true);
  assertEquals(isHelperKind(undefined), false);
});

Deno.test('F59: ?sync=1 is the full brain-sync, ?sync=light the light Remote sync, nothing else dispatches', () => {
  assertEquals(syncEvent('1'), 'brain-sync');
  assertEquals(syncEvent('light'), 'remote-sync');
  assertEquals(syncEvent(null), null);
  assertEquals(syncEvent('toString'), null);
  const [url, init] = brainDispatchRequest('https://oghbznqrrsslqutkgsaz.supabase.co', 'tok', 'remote-sync');
  assertEquals(url, 'https://api.github.com/repos/syed975/ninety9-crewhub/dispatches');
  assertEquals(JSON.parse(String(init.body)).event_type, 'remote-sync');
  assertEquals(JSON.parse(String(brainDispatchRequest('https://x.supabase.co', 'tok')[1].body)).event_type, 'brain-sync');
});
