// One shared Supabase client for the whole app.
// The URL and the public (anon) key come from build-time env vars set in Netlify.
// The anon key is safe in the browser: row-level security in the database decides
// what each signed-in person can read or change.
//
// F69: supabase-js is ~250 KB, so it loads as its own chunk (lib/sbclient.ts) instead of
// holding up the first paint. `supabase` below can be used right away, exactly like the real
// client: a call made before the chunk arrives (supabase.rpc(...), .from(...).select()...,
// supabase.auth.getSession(), supabase.channel(...).on(...).subscribe()) is remembered and run
// on the real client the moment it's there. Once loaded, every call goes straight to it.
import type { SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const URL_ = url || 'https://missing.supabase.co';

export const configured = Boolean(url && anonKey);

let real: SupabaseClient | null = null;
let loading: Promise<SupabaseClient> | null = null;

/** The real client (loads its chunk the first time). */
export function sbClient(): Promise<SupabaseClient> {
  loading ??= import('./sbclient').then((m) => (real = m.makeClient(URL_, anonKey || 'missing')));
  return loading;
}

/**
 * True when this phone has a saved sign-in (supabase-js keeps it in localStorage under
 * sb-<project>-auth-token). Lets the app paint its saved screens before the client loads;
 * the real check (getSession) still decides.
 */
export function hasSavedSession(): boolean {
  try {
    return !!localStorage.getItem(`sb-${new URL(URL_).hostname.split('.')[0]}-auth-token`);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- calls made before the chunk arrives

type Step = { get: PropertyKey } | { call: unknown[] };

// A stand-in for any chain like supabase.from('x').select('*').eq('id', 1): property reads and
// calls are recorded, and when it's awaited the same steps run on the real client.
function later(steps: Step[]): unknown {
  const run = async () => {
    let obj: any = await sbClient();
    let self: unknown;
    for (const s of steps) {
      if ('get' in s) { self = obj; obj = obj[s.get]; } else { obj = obj.apply(self, s.call); self = undefined; }
    }
    return obj; // a query builder: awaiting the promise below runs it
  };
  return new Proxy(function () { /* callable target */ }, {
    get(_t, p) {
      if (p === 'then') return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
      if (p === 'catch') return (bad: (e: unknown) => unknown) => run().catch(bad);
      if (p === 'finally') return (f: () => void) => run().finally(f);
      return later([...steps, { get: p }]);
    },
    apply(_t, _self, args) { return later([...steps, { call: args }]); },
  });
}

// Realtime channels are used without await (channel(...).on(...).subscribe()), so they get a
// small stand-in that replays its calls on the real channel and forwards later ones to it.
interface LazyChannel { ready: Promise<any> }
function lazyChannel(args: unknown[]): LazyChannel {
  const ops: [string, unknown[]][] = [];
  let ch: any = null;
  const stub: LazyChannel & Record<string, unknown> = {
    ready: sbClient().then((c) => {
      ch = (c.channel as (...a: unknown[]) => unknown)(...args);
      for (const [m, a] of ops) ch[m](...a);
      return ch;
    }),
  };
  for (const m of ['on', 'subscribe']) {
    stub[m] = (...a: unknown[]) => { if (ch) ch[m](...a); else ops.push([m, a]); return stub; };
  }
  return stub;
}

const auth = new Proxy({} as SupabaseClient['auth'], {
  get(_t, p) {
    if (real) { const v = (real.auth as any)[p]; return typeof v === 'function' ? v.bind(real.auth) : v; }
    // The only auth call whose answer is used without await.
    if (p === 'onAuthStateChange') {
      return (cb: Parameters<SupabaseClient['auth']['onAuthStateChange']>[0]) => {
        let sub: { unsubscribe: () => void } | null = null;
        let off = false;
        void sbClient().then((c) => { if (!off) sub = c.auth.onAuthStateChange(cb).data.subscription; });
        return { data: { subscription: { unsubscribe: () => { off = true; sub?.unsubscribe(); } } } };
      };
    }
    return later([{ get: 'auth' }, { get: p }]);
  },
});

export const supabase = new Proxy({} as SupabaseClient, {
  get(_t, p) {
    if (p === 'auth') return real ? real.auth : auth;
    if (p === 'removeChannel') {
      return (ch: unknown) => {
        const stub = ch as Partial<LazyChannel>;
        if (stub && stub.ready) return stub.ready.then((c) => (real as SupabaseClient).removeChannel(c));
        return sbClient().then((c) => c.removeChannel(ch as Parameters<SupabaseClient['removeChannel']>[0]));
      };
    }
    if (real) { const v = (real as any)[p]; return typeof v === 'function' ? v.bind(real) : v; }
    if (p === 'channel') return (...a: unknown[]) => lazyChannel(a);
    return later([{ get: p }]);
  },
});

// Start loading now: every screen needs it, and index.html already asked for the file.
if (configured) void sbClient();

// E2E only: the staging test build (VITE_E2E=1, .github/workflows/staging.yml) puts the client
// on window so Playwright can sign test accounts in with a password. Production builds never
// set VITE_E2E, so Vite drops this block from them.
if (import.meta.env.VITE_E2E === '1') (window as unknown as { __crewhubSupabase: typeof supabase }).__crewhubSupabase = supabase;
