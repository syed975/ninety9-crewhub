// Where the app opens. Every open and every sign-in lands on Home (0030), everyone's own
// dashboard (the partner: Creative). If Zuhayr switches Home off, the old home tabs are used instead
// (owner: Command, partner: Creative, crew: Hub, editor-only crew: Edits). The open tab is
// remembered only for this session (sessionStorage) and only while the app is in use:
// after 30 minutes away it opens on home again. A link with ?tab= (push, Slack) wins.
import type { NavRole } from '../modules/types';

const KEY = 'crewhub-tab';
const AWAY = 30 * 60 * 1000;

// Partner keeps Creative as home (Home is in his bar too).
export const HOME: Record<NavRole, string> = { owner: 'home', partner: 'creative', crew: 'home', editor: 'home' };
const FALLBACK: Record<NavRole, string> = { owner: 'dash', partner: 'creative', crew: 'hub', editor: 'edits' };

/** The tab to land on: Home, else the role's old home, else the first tab. */
export function homeTab(role: NavRole, keys: string[]): string {
  return [HOME[role], FALLBACK[role]].find((k) => keys.includes(k)) ?? keys[0];
}

interface Saved { p: string; tab: string; at: number }

function read(): Saved | null {
  try { return JSON.parse(sessionStorage.getItem(KEY) || 'null') as Saved | null; } catch { return null; }
}

/** The tab this person had open in this session, if they were here in the last 30 minutes. */
export function savedTab(personId: string): string | null {
  const v = read();
  return v && v.p === personId && Date.now() - v.at < AWAY ? v.tab : null;
}

export function saveTab(personId: string, tab: string): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ p: personId, tab, at: Date.now() })); } catch { /* private mode */ }
}

export function clearTab(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}

// Leaving the app counts as "last used now", so the 30 minutes start when it goes to the background.
document.addEventListener('visibilitychange', () => {
  const v = read();
  if (document.visibilityState === 'hidden' && v) saveTab(v.p, v.tab);
});

/** ?tab=pay&section=approvals from a link. Read once, then removed from the address bar. */
export function takeDeepLink(): { tab: string; section?: string } | null {
  const q = new URLSearchParams(window.location.search);
  const tab = q.get('tab');
  if (!tab) return null;
  const section = q.get('section') || undefined;
  q.delete('tab'); q.delete('section');
  const rest = q.toString();
  history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
  return { tab, section };
}

/** ?n=<id> from a push tap (0021): the notification to mark read. Read once, then removed. */
export function takeNoteId(): string | null {
  const q = new URLSearchParams(window.location.search);
  const n = q.get('n');
  if (!n) return null;
  q.delete('n');
  const rest = q.toString();
  history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
  return /^[0-9a-f-]{36}$/i.test(n) ? n : null;
}
