// Network wrapper (src/lib/net.ts, F32): reads retried once on a network error, writes never;
// the slow notice after 8 s. Run: deno test tests/net/
import { canRetry, netFetch, onSlow } from '../../src/lib/net.ts';

function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}
const U = 'https://x.supabase.co/rest/v1/';

Deno.test('which requests may be sent twice', () => {
  assertEquals(canRetry(U + 'tickets?select=*', 'GET'), true);
  assertEquals(canRetry(U + 'notifications', 'HEAD'), true);
  assertEquals(canRetry(U + 'rpc/home_dashboard', 'POST'), true);
  assertEquals(canRetry(U + 'rpc/grab_ticket', 'POST'), false);    // a write
  assertEquals(canRetry(U + 'notifications?id=in.(1)', 'PATCH'), false);
  assertEquals(canRetry(U + 'hours', 'POST'), false);
});

Deno.test('a read is retried once after a network error; a write is not', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => { calls++; return calls === 1 ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response('[]')); }) as typeof fetch;
  try {
    const r = await netFetch(U + 'rpc/home_frame', { method: 'POST', body: '{}' });
    assertEquals([r.status, calls], [200, 2]);
    calls = 0;
    let failed = false;
    try { await netFetch(U + 'rpc/grab_ticket', { method: 'POST', body: '{}' }); } catch { failed = true; }
    assertEquals([failed, calls], [true, 1]);
  } finally { globalThis.fetch = real; }
});

Deno.test('fast requests never raise the slow notice', async () => {
  const real = globalThis.fetch;
  const seen: boolean[] = [];
  const off = onSlow((s) => seen.push(s));
  globalThis.fetch = (() => Promise.resolve(new Response('[]'))) as typeof fetch;
  try { await netFetch(U + 'tickets'); assertEquals(seen, []); } finally { globalThis.fetch = real; off(); }
});
