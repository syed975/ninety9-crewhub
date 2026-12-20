// Notifications (0021): the Inbox list, unread count, notification settings and the board's
// "seen" / "Got it". RLS: everyone reads and marks only their own notifications, and reads and
// writes only their own settings row. Rows are made by the server (database triggers, notify()).
import { supabase } from './supabase';
import { remember } from './offline';

export interface Note { id: string; kind: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string }

const fail = (e: { message: string } | null) => (e ? e.message : null);

/** Kinds people can turn off, in the order Me shows them. slack: a Slack DM exists for it. */
export const KINDS: { kind: string; label: string; slack: boolean }[] = [
  { kind: 'board', label: 'Team posts', slack: false },
  { kind: 'offer', label: 'Shoots offered to you', slack: true },
  { kind: 'grab', label: 'Jobs you take', slack: true },
  { kind: 'task', label: 'Tasks given to you', slack: true },
  { kind: 'upload', label: 'Footage marked uploaded', slack: false },
  { kind: 'delivered', label: 'Finished work delivered', slack: false },
  { kind: 'shoot', label: 'Shoot changes', slack: true },
  { kind: 'nudge', label: 'Call time, raws and edit due reminders', slack: true },
  { kind: 'reply', label: 'Replies to your requests', slack: true },
  { kind: 'edit', label: 'Edit status changes', slack: true },
  { kind: 'hours', label: 'Hours approved or paid', slack: false },
  { kind: 'pay', label: 'Pay sent', slack: false },
  { kind: 'onboarding', label: 'Getting started steps', slack: false },
  { kind: 'mega', label: 'MEGA folder steps', slack: true },
  { kind: 'gear', label: 'Overdue gear', slack: false },
  { kind: 'clock', label: 'Still clocked in after a shoot', slack: false },
  { kind: 'avail', label: 'Next week not set (Sunday)', slack: false },
];

/** Your notifications, newest first. null when it failed and nothing was saved on this phone. */
export async function notes(limit = 80): Promise<Note[] | null> {
  const { data, error } = await supabase.from('notifications').select('id, kind, title, body, link, read_at, created_at')
    .order('created_at', { ascending: false }).limit(limit);
  return remember<Note[] | null>('notifications', error ? null : (data as Note[]) ?? [], null);
}

/** Tab badges in one call (nav_badges(), 0063): { inbox, crewhub? }. null when it failed or the
 *  server doesn't have it yet (the caller counts the old way). */
export async function navBadges(): Promise<Record<string, number> | null> {
  const { data, error } = await supabase.rpc('nav_badges');
  return error || !data || typeof data !== 'object' || Array.isArray(data) ? null : (data as Record<string, number>);
}

/** Unread count for the bell. 0 on any error. */
export async function unreadCount(): Promise<number> {
  const { count, error } = await supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
  return error ? 0 : count ?? 0;
}

export async function markRead(ids: string[]): Promise<string | null> {
  if (!ids.length) return null;
  const { error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids).is('read_at', null);
  return fail(error);
}

export async function markAllRead(): Promise<string | null> {
  const { error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
  return fail(error);
}

// Links: parseLink() in notelink.ts (exact links, 0051); opening one: openLink() in deeplink.ts.

// ---------------------------------------------------------------- settings

export interface Prefs { off_push: string[]; off_slack: string[] }

export async function myPrefs(personId: string): Promise<Prefs> {
  const { data, error } = await supabase.from('notification_prefs').select('off_push, off_slack').eq('person_id', personId).maybeSingle();
  return remember<Prefs>(`prefs:${personId}`, error ? null : (data as Prefs | null) ?? { off_push: [], off_slack: [] }, { off_push: [], off_slack: [] });
}

export async function savePrefs(personId: string, p: Prefs): Promise<string | null> {
  const { error } = await supabase.from('notification_prefs').upsert({ person_id: personId, off_push: p.off_push, off_slack: p.off_slack });
  return fail(error);
}

// ---------------------------------------------------------------- board: seen + Got it

export async function boardSeen(posts: string[]): Promise<void> {
  if (posts.length) await supabase.rpc('board_seen', { posts });
}

export async function boardGotIt(post: string): Promise<string | null> {
  const { error } = await supabase.rpc('board_got_it', { post });
  return fail(error);
}

/** My own reads (which posts I've seen / tapped Got it on). */
export async function myBoardReads(personId: string): Promise<{ board_id: string; got_it_at: string | null }[]> {
  const { data, error } = await supabase.from('board_reads').select('board_id, got_it_at').eq('person_id', personId);
  return remember(`board_reads:${personId}`, error ? null : data ?? [], []);
}

export interface Receipt { board_id: string; seen: number; total: number; seen_by: string[]; got_it_by: string[]; not_seen: string[] }

/** Owner/partner: who has seen each post. Empty for crew (and on error). */
export async function boardReceipts(posts: string[]): Promise<Receipt[]> {
  if (!posts.length) return [];
  const { data, error } = await supabase.rpc('board_receipts', { posts });
  return error ? [] : (data as Receipt[]) ?? [];
}
