// Zuhayr's private calendar feed (F57, 0068): a read-only .ics link with his owner token in it.
// Confirmed shoots + his meetings for the next 60 days, no money. Owner only (the server refuses
// everyone else). Rotating makes a new token; the old link stops working at once.
import { supabase } from './supabase';

const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '';

/** The https link for a token, and the webcal one calendar apps subscribe to. */
export function feedUrls(token: string, root = base): { https: string; webcal: string } {
  const https = `${root.replace(/\/$/, '')}/functions/v1/calendar-feed/${token}.ics`;
  return { https, webcal: https.replace(/^https:/, 'webcal:') };
}

const why = (m: string) => (/OWNER_ONLY/.test(m) ? 'Only Zuhayr can see this.' : 'Could not load the calendar link. Try again.');

export async function feedToken(): Promise<{ token: string | null; error: string | null }> {
  const { data, error } = await supabase.rpc('calendar_feed_get');
  return error ? { token: null, error: why(error.message) } : { token: data as string, error: null };
}

export async function rotateFeed(): Promise<{ token: string | null; error: string | null }> {
  const { data, error } = await supabase.rpc('calendar_feed_rotate');
  return error ? { token: null, error: why(error.message) } : { token: data as string, error: null };
}
