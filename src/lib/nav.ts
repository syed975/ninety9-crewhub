// Where the app opens. Every open and every sign-in lands on Home (0030), everyone's own
// dashboard (the partner too, since 0032). If Zuhayr switches Home off, the old home tabs are used instead
// (owner: Command, partner: Creative, crew: Hub, editor-only crew: Edits). The open tab is
// remembered only for this session (sessionStorage) and only while the app is in use:
// after 30 minutes away it opens on home again. A link with ?tab= (push, Slack) wins.
import type { NavRole } from '../modules/types';
import { ITEM_KEYS, parseLink, type NoteLink } from './notelink';

const KEY = 'crewhub-tab';
const AWAY = 30 * 60 * 1000;

// Everyone opens on Home (Slate, 0032). The partner's Creative page is under Me > Edits.
export const HOME: Record<NavRole, string> = { owner: 'home', partner: 'home', crew: 'home', editor: 'home' };
const FALLBACK: Record<NavRole, string> = { owner: 'dash', partner: 'creative', crew: 'hub', editor: 'edits' };

// Old tab keys that now live inside another tab (0032): [tab, segment]. ?tab=shoots links,
// openShoot() and Back from a shoot page land on Schedule, on its shoot list.
export const ALIAS: Record<string, [string, string]> = { shoots: ['schedule', 'list'] };

// A segment asked for by a link or alias, picked up once by the tab that owns it.
let wantSeg: { tab: string; seg: string } | null = null;
/** Resolve an old key to its tab, remembering the segment it pointed at. */
export function resolveTab(key: string): string {
  const a = ALIAS[key];
  if (!a) return key;
  wantSeg = { tab: a[0], seg: a[1] };
  return a[0];
}
/** A link or ctx.go(tab, section) asks a tab with segments (Jobs) to open on one. */
export function askSeg(tab: string, seg: string): void { wantSeg = { tab, seg }; }
/** The segment a link asked for on this tab, if any (read once). */
export function takeSeg(tab: string): string | null {
  if (wantSeg?.tab !== tab) return null;
  const s = wantSeg.seg;
  wantSeg = null;
  return s;
}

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
  // Keep the page in the address bar (?tab=remote): a reload stays put, and on desktop each
  // window (or a copied link) opens its own page (Zuhayr 12/20: several windows, several screens).
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('tab') === tab) return;
    q.set('tab', tab);
    history.replaceState(history.state, '', window.location.pathname + '?' + q.toString() + window.location.hash);
  } catch { /* never breaks navigation */ }
}

export function clearTab(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}

// Leaving the app counts as "last used now", so the 30 minutes start when it goes to the background.
document.addEventListener('visibilitychange', () => {
  const v = read();
  if (document.visibilityState === 'hidden' && v) saveTab(v.p, v.tab);
});

/**
 * ?tab=pay&section=approvals (and ?ticket=, ?edit=, ?lead=, ?reminder=, 0051) from a link. Read
 * once, then removed from the address bar. ?shoot= stays: the shoot page reads it (shootlink.ts).
 */
export function takeDeepLink(): NoteLink | null {
  const link = parseLink(window.location.search);
  if (!link) return null;
  const q = new URLSearchParams(window.location.search);
  for (const k of ['tab', 'section', ...ITEM_KEYS]) q.delete(k);
  const rest = q.toString();
  history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
  return link;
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
