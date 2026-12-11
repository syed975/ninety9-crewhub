// Global search (0027): one call to search_all(), which runs with the signed-in person's own
// permissions (RLS) and returns only what they could already open. Recent searches stay on
// this device (localStorage), per person.
import { supabase } from './supabase';

export interface Hit {
  grp: string; ref: string; title: string; sub: string | null;
  tab: string; section: string | null; shoot_id: string | null; person_id: string | null; rank: number;
}

/** Group order and labels, as the sheet shows them. Unknown groups are ignored. */
export const GROUPS: { grp: string; label: string; icon: string }[] = [
  { grp: 'shoots', label: 'Shoots', icon: 'shoots' },
  { grp: 'jobs', label: 'Open jobs', icon: 'hub' },
  { grp: 'people', label: 'People', icon: 'team' },
  { grp: 'edits', label: 'Edits', icon: 'edits' },
  { grp: 'resources', label: 'Resources', icon: 'resources' },
  { grp: 'inbox', label: 'Inbox', icon: 'inbox' },
  { grp: 'quotes', label: 'Quotes', icon: 'quote' },
  { grp: 'booking', label: 'Booking intake', icon: 'booking' },
  { grp: 'office', label: 'Office', icon: 'office' },
];

/** Results for q, or an error message. Fewer than 2 letters: no call, no results. */
export async function searchAll(q: string, lim = 8): Promise<{ hits: Hit[]; error: string | null }> {
  if (q.trim().length < 2) return { hits: [], error: null };
  const { data, error } = await supabase.rpc('search_all', { q: q.trim(), lim });
  if (error) return { hits: [], error: error.message };
  return { hits: (data as Hit[]) ?? [], error: null };
}

const KEY = (personId: string) => `crewhub-search:${personId}`;
const MAX_RECENT = 6;

export function recentSearches(personId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(personId)) || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT) : [];
  } catch { return []; }
}

export function rememberSearch(personId: string, q: string): void {
  const t = q.trim().slice(0, 80);
  if (t.length < 2) return;
  const list = [t, ...recentSearches(personId).filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, MAX_RECENT);
  try { localStorage.setItem(KEY(personId), JSON.stringify(list)); } catch { /* private mode */ }
}

export function clearSearches(personId: string): void {
  try { localStorage.removeItem(KEY(personId)); } catch { /* private mode */ }
}
