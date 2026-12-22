// Sign-in helpers. Anyone can create a login with Google or an email link (0012), but a
// login only sees data once it's linked to an active row in `people`: automatically when
// the email matches, otherwise by claiming a name that Zuhayr approves. RLS enforces it.
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { clearOffline, remember } from './offline';
import { clearTab } from './nav';

export type Role = 'owner' | 'partner' | 'crew';

export interface Person {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  active: boolean;
}

const redirectTo = () => window.location.origin + '/';

export async function sendEmailLink(email: string): Promise<string | null> {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    // Open sign-in: an unlinked login sees nothing until it's linked (RLS).
    options: { emailRedirectTo: redirectTo(), shouldCreateUser: true },
  });
  if (!error) return null;
  if (/signups? not allowed/i.test(error.message)) return 'New sign-ups are turned off. Ask Zuhayr.';
  return error.message;
}

export async function signInWithGoogle(): Promise<string | null> {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    // Always show Google's account picker, so a browser signed into the wrong
    // Google account doesn't log in with it automatically.
    options: { redirectTo: redirectTo(), queryParams: { prompt: 'select_account' } },
  });
  return error ? error.message : null;
}

export async function signOut(): Promise<void> {
  await clearOffline(); // don't leave this person's saved data on a shared phone
  clearTab(); // the next sign-in lands on its own home tab
  await supabase.auth.signOut();
}

export async function getSession(): Promise<Session | null> {
  const { data } = await supabase.auth.getSession();
  return data.session;
}

// The signed-in person's own row. RLS only returns rows they're allowed to see,
// so for crew this is exactly one row (their own) or none if they aren't invited.
// Offline: returns the last saved copy, so the app opens without signal.
// A real "not invited" answer (no error, no row) is never replaced by a saved copy.
export async function loadMe(): Promise<Person | null> {
  const { data, error } = await supabase.rpc('current_person');
  if (!error) {
    const row = (Array.isArray(data) ? data[0] : data) as Person | undefined;
    const me = row && row.active ? row : null;
    return remember<Person | null>('me', me, null);
  }
  return remember<Person | null>('me', null, null);
}

export function onAuthChange(cb: () => void): void {
  supabase.auth.onAuthStateChange(() => cb());
}
