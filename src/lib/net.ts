// Every Supabase request goes through netFetch() (supabase.ts), F32:
//   * a read that fails with a network error (no answer at all) is tried once more after a
//     short wait. Writes are never retried: the first one may have reached the server.
//   * a request still waiting after 8 seconds counts as slow; the shell shows
//     "Still loading… (slow connection)" with Retry while any request is slow (onSlow()).
//   * at most MAX_IN_FLIGHT (4) requests are out at once, app-wide (F49). The rest wait in a
//     first-in, first-out line; Home's main call (home_dashboard) goes to the front. Staging and
//     prod run on a small database: 17 calls at once made each one take 4–8 s and time out, while
//     the same calls one after another take well under a second in total.
// When the network is fast nothing changes: one request, no notice.
// No DOM here, so tests/net can run it in Deno.

export const SLOW_MS = 8000;
const RETRY_WAIT_MS = 600;

// RPCs that only read. A network error on one of these is safe to send again.
const READ_RPC = new Set([
  'agent_queues', 'assign_picker', 'autopilot_page', 'board_receipts', 'channel_rows', 'command_center', 'copy_last_brief', 'crew_flow', 'crew_workload',
  'current_person', 'edit_board', 'edit_folders', 'gear_desk', 'gear_shoots', 'home_briefs', 'home_dashboard', 'home_frame',
  'hub_counts', 'job_brief', 'lead_notes', 'mega_last_run_at', 'mega_me', 'mega_queue', 'my_claim',
  'my_footage_folders', 'my_offers', 'nav_badges', 'my_pay_statements', 'my_pay_summary', 'my_week', 'onboarding_asks', 'onboarding_progress',
  'pay_period_preview', 'payroll_ready_count', 'research_stats', 'retainer_mix', 'sales_desk', 'schedule_lanes', 'schedule_shoots', 'search_all',
  'shoot_extras', 'shoot_folder', 'shoot_page', 'stage_tags_page', 'task_folders', 'team_board', 'team_cards', 'team_list', 'team_look',
  'team_person_shoots', 'team_schedule', 'team_week', 'ticket_briefs', 'ticket_links', 'unclaimed_names', 'who_is_free',
]);

/** True when a request can be sent again after a network error: GET / HEAD, or a read-only RPC. */
export function canRetry(url: string, method = 'GET'): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD') return true;
  const rpc = /\/rest\/v1\/rpc\/([a-z0-9_]+)/.exec(url);
  return m === 'POST' && !!rpc && READ_RPC.has(rpc[1]);
}

// ---------------------------------------------------------------- slow requests

let slowNow = 0;
const listeners = new Set<(slow: boolean) => void>();
const tell = () => listeners.forEach((f) => f(slowNow > 0));
/** Called with true while any request has been waiting more than 8 s, false once none is. */
export function onSlow(fn: (slow: boolean) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the line (F49)

export const MAX_IN_FLIGHT = 4;
// RPCs that skip to the front of the line: the screen's main call, so first paint isn't stuck
// behind background reads.
const FIRST = new Set(['home_dashboard']);
let inFlight = 0;
const line: { go: () => void; signal?: AbortSignal | null }[] = [];

/** Wait for a free slot. Resolves when this request may start; call free() when it's done. */
function slot(url: string, signal?: AbortSignal | null): Promise<void> {
  if (inFlight < MAX_IN_FLIGHT) { inFlight++; return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const entry = { go: () => { inFlight++; resolve(); }, signal };
    const rpc = /\/rest\/v1\/rpc\/([a-z0-9_]+)/.exec(url);
    if (rpc && FIRST.has(rpc[1])) line.unshift(entry); else line.push(entry);
    // Given up while waiting: leave the line without taking a slot.
    signal?.addEventListener('abort', () => {
      const i = line.indexOf(entry);
      if (i >= 0) { line.splice(i, 1); reject(new DOMException('Aborted', 'AbortError')); }
    }, { once: true });
  });
}
function free(): void {
  inFlight--;
  line.shift()?.go();
}
/** For tests: requests out now and waiting. */
export const lineState = () => ({ inFlight, waiting: line.length });

// ---------------------------------------------------------------- shared reads + saved copies (F69)

// The same read asked twice while the first is still out (two screens, a redraw racing a
// Realtime event) shares one request: same method, URL, body, token and headers that shape the
// answer. Each caller gets its own copy of the response. Writes are never shared.
const sharing = new Map<string, Promise<Response>>();
function shareKey(url: string, method: string, init?: RequestInit): string | null {
  if (!canRetry(url, method) || init?.signal) return null;
  const body = init?.body == null ? '' : typeof init.body === 'string' ? init.body : null;
  if (body === null) return null;
  const hd = new Headers(init?.headers);
  return [method.toUpperCase(), url, body, hd.get('authorization'), hd.get('accept'), hd.get('prefer'), hd.get('range')].join('\n');
}

/** Where read answers are saved for offline (offline.ts gives it IndexedDB; none in tests). */
export interface ReadCache {
  put(key: string, body: string, status: number, headers: Record<string, string>): void;
  get(key: string): Promise<{ body: string; status: number; headers: Record<string, string>; at: number } | null>;
  /** Called when a saved answer was used because the network failed. */
  used(at: number): void;
}
let cache: ReadCache | null = null;
export function setReadCache(c: ReadCache | null): void { cache = c; }
const SAVE_MAX = 512 * 1024; // bigger answers aren't kept
// Key without the token (it changes every hour); sign-out clears the whole store (offline.ts).
const cacheKey = (url: string, method: string, body: unknown) => `${method.toUpperCase()} ${url} ${typeof body === 'string' ? body : ''}`;

/**
 * fetch() for every Supabase request: the slow notice, one retry for reads, identical reads
 * shared, and (F69) for reads: each good answer saved; when the network fails, the last saved
 * answer comes back instead, so every screen still opens read only with no signal.
 */
export async function netFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
  const key = typeof input === 'string' ? shareKey(url, method, init) : null;
  if (!key) return send(input, init, url, method);
  let p = sharing.get(key);
  if (!p) {
    p = readWithCache(input, init, url, method);
    sharing.set(key, p);
    const done = () => { if (sharing.get(key) === p) sharing.delete(key); };
    p.then(done, done);
  }
  return (await p).clone();
}

async function readWithCache(input: RequestInfo | URL, init: RequestInit | undefined, url: string, method: string): Promise<Response> {
  const ck = cacheKey(url, method, init?.body);
  try {
    const res = await send(input, init, url, method);
    if (cache && (res.status === 200 || res.status === 206)) {
      const c = cache;
      // content-range carries PostgREST's row counts (count: 'exact'), so it's kept with the body.
      const hd: Record<string, string> = {};
      for (const h of ['content-type', 'content-range']) { const v = res.headers.get(h); if (v) hd[h] = v; }
      void res.clone().text().then((t) => { if (t.length <= SAVE_MAX) c.put(ck, t, res.status, hd); }, () => {});
    }
    return res;
  } catch (e) {
    if ((e as Error).name === 'AbortError' || !cache) throw e;
    const saved = await cache.get(ck);
    if (!saved) throw e;
    cache.used(saved.at);
    return new Response(saved.body, { status: saved.status, headers: saved.headers });
  }
}

/** One request: the line, the slow notice and one retry for reads (see the top of this file). */
async function send(input: RequestInfo | URL, init: RequestInit | undefined, url: string, method: string): Promise<Response> {
  let slow = false;
  // The slow notice counts from the tap, so time spent waiting in the line counts too.
  const t = setTimeout(() => { slow = true; slowNow++; tell(); }, SLOW_MS);
  let got = false;
  try {
    await slot(url, init?.signal);
    got = true;
    try {
      return await fetch(input, init);
    } catch (e) {
      // AbortError (the caller gave up) and writes go straight back to the caller.
      if ((e as Error).name === 'AbortError' || init?.signal?.aborted || !canRetry(url, method)) throw e;
      await wait(RETRY_WAIT_MS);
      return await fetch(input, init);
    }
  } finally {
    if (got) free();
    clearTimeout(t);
    if (slow) { slowNow--; tell(); }
  }
}
