// Sign-in helpers. CrewHub is invite-only: anyone can authenticate with Google or an
// email link, but only people Zuhayr added (an active row in `people`) get past the
// "not invited" screen, and the database enforces the same rule with RLS.
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { clearOffline, remember } from './offline';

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
    // The database refuses to create an account for any email that isn't on the
    // active people list (trigger crewhub_gate_new_auth_user), so this is safe.
    options: { emailRedirectTo: redirectTo(), shouldCreateUser: true },
  });
  if (!error) return null;
  // The gate surfaces as "Database error saving new user" (or our CREWHUB_NOT_INVITED code).
  if (/database error saving new user|crewhub_not_invited|signups? not allowed/i.test(error.message)) {
    return "That email isn't on the crew list yet. Ask Zuhayr to add you.";
  }
  return error.message;
}

export async function signInWithGoogle(): Promise<string | null> {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: redirectTo() },
  });
  return error ? error.message : null;
}

export async function signOut(): Promise<void> {
  await clearOffline(); // don't leave this person's saved data on a shared phone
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
