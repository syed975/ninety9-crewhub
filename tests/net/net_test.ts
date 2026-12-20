// Network wrapper (src/lib/net.ts, F32): reads retried once on a network error, writes never;
// the slow notice after 8 s. Run: deno test tests/net/
import { canRetry, lineState, MAX_IN_FLIGHT, netFetch, onSlow, setReadCache } from '../../src/lib/net.ts';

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

Deno.test('no more than 4 requests out at once; Home first, then first in, first out (F49)', async () => {
  const real = globalThis.fetch;
  const started: string[] = [];
  const hold: (() => void)[] = [];
  let peak = 0, live = 0;
  globalThis.fetch = ((u: string) => {
    started.push(u.split('/').pop()!);
    live++; peak = Math.max(peak, live);
    return new Promise<Response>((r) => hold.push(() => { live--; r(new Response('[]')); }));
  }) as typeof fetch;
  try {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'rpc/home_dashboard', 'g'];
    const all = names.map((n) => netFetch(U + n, { method: n.startsWith('rpc/') ? 'POST' : 'GET' }));
    await new Promise((r) => setTimeout(r, 0));
    assertEquals([started.length, lineState().waiting], [MAX_IN_FLIGHT, 4]);
    while (hold.length) { hold.shift()!(); await new Promise((r) => setTimeout(r, 0)); }
    await Promise.all(all);
    assertEquals(started, ['a', 'b', 'c', 'd', 'home_dashboard', 'e', 'f', 'g']);
    assertEquals([peak, lineState().inFlight, lineState().waiting], [4, 0, 0]);
  } finally { globalThis.fetch = real; }
});

Deno.test('a request given up while waiting leaves the line', async () => {
  const real = globalThis.fetch;
  const hold: (() => void)[] = [];
  globalThis.fetch = (() => new Promise<Response>((r) => hold.push(() => r(new Response('[]'))))) as typeof fetch;
  try {
    const busy = [1, 2, 3, 4].map((i) => netFetch(U + 't' + i));
    const ac = new AbortController();
    const waiting = netFetch(U + 'late', { signal: ac.signal });
    ac.abort();
    let name = '';
    try { await waiting; } catch (e) { name = (e as Error).name; }
    assertEquals([name, lineState().waiting], ['AbortError', 0]);
    while (hold.length) hold.shift()!();
    await Promise.all(busy);
    assertEquals(lineState(), { inFlight: 0, waiting: 0 });
  } finally { globalThis.fetch = real; }
});

Deno.test('the same read asked twice at once is one request; each caller gets the answer (F69)', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  let release: () => void = () => {};
  globalThis.fetch = (() => { calls++; return new Promise<Response>((r) => { release = () => r(new Response('[1]')); }); }) as typeof fetch;
  try {
    const init = { method: 'POST', body: '{}', headers: { authorization: 'Bearer a' } };
    const a = netFetch(U + 'rpc/home_frame', init), b = netFetch(U + 'rpc/home_frame', init);
    await new Promise((r) => setTimeout(r, 0));
    release();
    const [ra, rb] = await Promise.all([a, b]);
    assertEquals([calls, await ra.text(), await rb.text()], [1, '[1]', '[1]']);
    // Writes are never shared.
    calls = 0;
    globalThis.fetch = (() => { calls++; return Promise.resolve(new Response('{}')); }) as typeof fetch;
    await Promise.all([netFetch(U + 'rpc/grab_ticket', init), netFetch(U + 'rpc/grab_ticket', init)]);
    assertEquals(calls, 2);
  } finally { globalThis.fetch = real; }
});

Deno.test('no signal: a read gets its last saved answer; a write still fails (F69)', async () => {
  const real = globalThis.fetch;
  const store = new Map<string, { body: string; status: number; headers: Record<string, string>; at: number }>();
  let usedAt = 0;
  setReadCache({
    put: (k, body, status, headers) => { store.set(k, { body, status, headers, at: 42 }); },
    get: (k) => Promise.resolve(store.get(k) ?? null),
    used: (at) => { usedAt = at; },
  });
  try {
    globalThis.fetch = (() => Promise.resolve(new Response('[{"id":1}]', { headers: { 'content-range': '0-0/1' } }))) as typeof fetch;
    await netFetch(U + 'tickets?select=*');
    await new Promise((r) => setTimeout(r, 10)); // saved after the answer is read
    globalThis.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
    const r = await netFetch(U + 'tickets?select=*');
    assertEquals([await r.text(), r.headers.get('content-range'), usedAt], ['[{"id":1}]', '0-0/1', 42]);
    let failed = false;
    try { await netFetch(U + 'rpc/grab_ticket', { method: 'POST', body: '{}' }); } catch { failed = true; }
    assertEquals(failed, true);
  } finally { globalThis.fetch = real; setReadCache(null); }
});
