// The real Supabase client (supabase-js: auth, PostgREST, Realtime, Storage). F69: its own chunk,
// about half of what the app used to download before the first paint. lib/supabase.ts starts
// loading it at once (and index.html preloads it, vite.config.ts), so it arrives alongside the app.
// Nothing imports this file except lib/supabase.ts.
import { createClient } from '@supabase/supabase-js';
import { netFetch, setReadCache } from './net';
import { readCache } from './offline';

// Good read answers are saved on this phone and used when the network fails (net.ts, offline.ts).
setReadCache(readCache);

export function makeClient(url: string, anonKey: string) {
  return createClient(url, anonKey, {
    auth: {
      persistSession: true, // stay signed in on the phone
      autoRefreshToken: true,
      detectSessionInUrl: true, // finish email-link and Google sign-in on return
      flowType: 'pkce',
    },
    // Reads retried once on a network error; slow requests raise the "Still loading" notice (net.ts).
    global: { fetch: netFetch },
  });
}
