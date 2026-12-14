// One shared Supabase client for the whole app.
// The URL and the public (anon) key come from build-time env vars set in Netlify.
// The anon key is safe in the browser: row-level security in the database decides
// what each signed-in person can read or change.
import { createClient } from '@supabase/supabase-js';
import { netFetch } from './net';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const configured = Boolean(url && anonKey);

export const supabase = createClient(url || 'https://missing.supabase.co', anonKey || 'missing', {
  auth: {
    persistSession: true, // stay signed in on the phone
    autoRefreshToken: true,
    detectSessionInUrl: true, // finish email-link and Google sign-in on return
    flowType: 'pkce',
  },
  // Reads retried once on a network error; slow requests raise the "Still loading" notice (net.ts).
  global: { fetch: netFetch },
});
