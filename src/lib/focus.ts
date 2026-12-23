// F72 (0086): Zuhayr's focus list and the "Decided by agents" feed, from home_focus().
// Home draws from the copy kept here (memory, then this phone's localStorage), so the first paint
// has the list; loadFocus() asks the server and Home redraws when it's back.
// "Done" on a focus row only hides it on this phone for this session (sessionStorage): the list
// itself is BRAIN's (Sales/Zuhayr focus list.md), so the next sync is what really removes it.
import { supabase } from './supabase';

export interface FocusItem { n: number; title: string; detail: string | null }
export interface Focus { updated: string | null; updated_at: string | null; items: FocusItem[] }
export interface Decided { agent: string; at: string; text: string; by: 'brain' | 'agent' | 'zuhayr' | 'expired' }
export interface FocusData { focus: Focus | null; decided: Decided[]; synced_at: string | null }

const KEY = 'crewhub-focus';
const HIDE = 'crewhub-focus-done';
let mem: FocusData | null = null;
let at = 0;

/** Keep only well-formed rows; the list is capped at 5 here too. */
export function cleanFocus(raw: unknown): FocusData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<FocusData>;
  const f = r.focus && typeof r.focus === 'object' && Array.isArray(r.focus.items) ? r.focus : null;
  return {
    focus: f ? {
      updated: typeof f.updated === 'string' ? f.updated : null,
      updated_at: typeof f.updated_at === 'string' ? f.updated_at : null,
      items: f.items.filter((x) => x && typeof x.title === 'string' && x.title).slice(0, 5)
        .map((x, i) => ({ n: typeof x.n === 'number' ? x.n : i + 1, title: x.title, detail: typeof x.detail === 'string' && x.detail ? x.detail : null })),
    } : null,
    decided: (Array.isArray(r.decided) ? r.decided : []).filter((x) => x && typeof x.text === 'string' && typeof x.at === 'string').slice(0, 20),
    synced_at: typeof r.synced_at === 'string' ? r.synced_at : null,
  };
}

/** What's on this phone now (null before the first load ever). */
export function savedFocus(): FocusData | null {
  if (mem) return mem;
  try { mem = cleanFocus(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { mem = null; }
  return mem;
}

/** Ask the server (at most every 20 s unless forced). null when it failed; the saved copy stays. */
export async function loadFocus(force = false): Promise<FocusData | null> {
  if (!force && mem && Date.now() - at < 20e3) return mem;
  const { data, error } = await supabase.rpc('home_focus');
  if (error) return null;
  const got = cleanFocus(data) ?? { focus: null, decided: [], synced_at: null };
  mem = got; at = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify(got)); } catch { /* private mode */ }
  return got;
}

/** The key a "Done" tick is kept under: the title, so a reworded item comes back. */
const doneKey = (x: FocusItem) => x.title.toLowerCase().replace(/\s+/g, ' ').trim();
function hidden(): string[] {
  try { const v = JSON.parse(sessionStorage.getItem(HIDE) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
export function hideFocus(x: FocusItem, on = true): void {
  const k = doneKey(x);
  const list = hidden().filter((y) => y !== k);
  if (on) list.push(k);
  try { sessionStorage.setItem(HIDE, JSON.stringify(list)); } catch { /* private mode */ }
}
/** The focus items still showing on this phone (Done ticks left out). */
export function openFocus(d: FocusData | null): FocusItem[] {
  const h = new Set(hidden());
  return (d?.focus?.items ?? []).filter((x) => !h.has(doneKey(x)));
}
