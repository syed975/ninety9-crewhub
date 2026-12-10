// deno test supabase/functions — Slack signature check and ticket post layout.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { claimAlertText, linkPrompt, safeEqual, ticketBlocks, verifySlack } from './slack.ts';

const secret = '8f742231b10e8888abcd99yyyzzz85a5';
const body = 'payload=%7B%22type%22%3A%22block_actions%22%7D';

async function sign(ts: string, raw: string, key = secret): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`v0:${ts}:${raw}`)));
  return 'v0=' + [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.test('verifySlack accepts a fresh, correctly signed request', async () => {
  const now = 1_765_000_000;
  assert(await verifySlack(secret, String(now), await sign(String(now), body), body, now + 10));
});

Deno.test('verifySlack rejects a wrong signature, a changed body and a wrong secret', async () => {
  const now = 1_765_000_000, ts = String(now);
  const good = await sign(ts, body);
  assertEquals(await verifySlack(secret, ts, good.slice(0, -1) + '0', body, now), good.endsWith('0'));
  assertEquals(await verifySlack(secret, ts, good, body + 'x', now), false);
  assertEquals(await verifySlack(secret, ts, await sign(ts, body, 'other'), body, now), false);
});

Deno.test('verifySlack rejects requests older than 5 minutes (replay)', async () => {
  const now = 1_765_000_000, ts = String(now - 301);
  assertEquals(await verifySlack(secret, ts, await sign(ts, body), body, now), false);
  const ok = String(now - 299);
  assert(await verifySlack(secret, ok, await sign(ok, body), body, now));
});

Deno.test('verifySlack rejects missing headers or secret', async () => {
  assertEquals(await verifySlack('', '1', 'v0=x', body, 1), false);
  assertEquals(await verifySlack(secret, null, 'v0=x', body, 1), false);
  assertEquals(await verifySlack(secret, '1', null, body, 1), false);
});

Deno.test('safeEqual', () => {
  assert(safeEqual('abc', 'abc'));
  assert(!safeEqual('abc', 'abd'));
  assert(!safeEqual('abc', 'abcd'));
});

Deno.test('ticketBlocks: three grab buttons with ticket ids, no money', () => {
  const base = { kind: 'Video', day: '2026-12-12', due: null, start_time: '6 PM', end_time: null, place: 'Dallas', est_hours: 3, client: 'Acme' };
  const msg = ticketBlocks([
    { id: 'shoot-1', part: 'shoot', title: 'Acme promo', ...base },
    { id: 'edit-1', part: 'edit', title: 'Acme promo – edit', ...base },
  ]);
  // deno-lint-ignore no-explicit-any
  const actions = (msg.blocks as any[]).find((b) => b.type === 'actions').elements;
  // deno-lint-ignore no-explicit-any
  const byId = Object.fromEntries(actions.map((e: any) => [e.action_id, e.value]));
  assertEquals(byId, { grab_shoot_edit: 'shoot-1', grab_shoot: 'shoot-1', grab_edit: 'edit-1' });
  assert(!JSON.stringify(msg).includes('$'), 'ticket posts must not show prices');
});

Deno.test('linkPrompt: one-tap button to /link-slack with the code, code shown as fallback', () => {
  const msg = linkPrompt('AB2C3D');
  // deno-lint-ignore no-explicit-any
  const btn = (msg.blocks as any[]).find((b) => b.type === 'actions').elements[0];
  assertEquals(btn.url, 'https://crewhub.ninety9studios.com/link-slack?code=AB2C3D');
  assertEquals(btn.text.text, 'Link my Slack');
  assert(msg.text.includes('AB2C3D'));
  assert(JSON.stringify(msg.blocks).includes('AB2C3D'));
});

Deno.test('claimAlertText names the person, the email and where to approve', () => {
  assertEquals(claimAlertText('Afan', 'afan@example.com'),
    'Afan wants to sign in to CrewHub (afan@example.com). Approve in Crew hub → Approvals: https://crewhub.ninety9studios.com');
  assert(claimAlertText('Isa', null).includes('(no email)'));
});
