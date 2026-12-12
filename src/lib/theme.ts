// Slate looks: 4 styles x 3 palettes = 12 themes, plus Auto (Call Sheet / Paper & Red when the
// phone is in light mode, Slate / Ink & Red when dark). Default: Slate / Ink & Red.
// Sets data-style + data-palette on <html>; src/styles/themes.css has the tokens for each pair.
//
// Where the choice is kept: this phone (localStorage, applied before the first paint), and the
// person's own profile row (profiles.ui_style / ui_palette, 0033) so it follows them to other
// devices. People who never picked one get the team default Zuhayr sets in Settings
// (team_look(), 0033). Swatch colors below are the palette's bg / surface / text / accent,
// for the picker only (drawn as SVG fills; the CSP blocks inline styles).
import { supabase } from './supabase';
import { frameProfile } from './data';
import { forgetFrame, once } from './frame';

export type StyleId = 'slate' | 'glass' | 'grid' | 'callsheet';
export interface Palette { id: string; name: string; mode: 'light' | 'dark'; sw: string[] }
export interface Theme { style: StyleId; palette: string }
export type Choice = Theme | 'auto';

export const STYLE_NAMES: Record<StyleId, string> = { slate: 'Slate', glass: 'Glass', grid: 'Grid', callsheet: 'Call Sheet' };
export const PALETTES: Record<StyleId, Palette[]> = {
  slate: [
    { id: 'ink-red', name: 'Ink & Red', mode: 'dark', sw: ['#121418', '#1A1D22', '#F3EEE4', '#FF3B3B'] },
    { id: 'tungsten', name: 'Tungsten', mode: 'dark', sw: ['#141312', '#1C1B19', '#F3EEE4', '#FFB020'] },
    { id: 'night-shoot', name: 'Night Shoot', mode: 'dark', sw: ['#0E1320', '#151C2C', '#F3EEE4', '#FF4D4D'] },
  ],
  glass: [
    { id: 'classic', name: 'Classic', mode: 'light', sw: ['#F2F2F7', '#FFFFFF', '#000000', '#D70015'] },
    { id: 'graphite', name: 'Graphite', mode: 'dark', sw: ['#0B0B0D', '#1C1C1E', '#F5F5F7', '#FF453A'] },
    { id: 'sand', name: 'Sand', mode: 'light', sw: ['#F4F1EC', '#FFFFFF', '#1C1A17', '#B53A0B'] },
  ],
  grid: [
    { id: 'terminal', name: 'Terminal', mode: 'dark', sw: ['#0A0C10', '#10141B', '#E6FFF6', '#3CFF9E'] },
    { id: 'synthwave', name: 'Synthwave', mode: 'dark', sw: ['#0D0A14', '#140F1E', '#F4EEFF', '#FF3EDB'] },
    { id: 'ice', name: 'Ice', mode: 'dark', sw: ['#081018', '#0D1824', '#E8F8FF', '#2EE6FF'] },
  ],
  callsheet: [
    { id: 'paper-red', name: 'Paper & Red', mode: 'light', sw: ['#FAF8F3', '#FFFFFF', '#121418', '#C8102E'] },
    { id: 'hi-vis', name: 'Hi-Vis', mode: 'light', sw: ['#FFFFFF', '#F0F0F0', '#0A0A0A', '#FF6A00'] },
    { id: 'blueprint', name: 'Blueprint', mode: 'light', sw: ['#F4F7FB', '#FFFFFF', '#0B2545', '#0B57D0'] },
  ],
};

export const DEFAULT: Theme = { style: 'slate', palette: 'ink-red' };
const AUTO_LIGHT: Theme = { style: 'callsheet', palette: 'paper-red' };
const KEY = 'slate-theme';

/** A stored style + palette pair, checked against the list. 'auto' is its own choice. */
export function toChoice(style: unknown, palette: unknown): Choice | null {
  if (style === 'auto') return 'auto';
  if (typeof style !== 'string' || !(style in PALETTES)) return null;
  const s = style as StyleId;
  return PALETTES[s].some((p) => p.id === palette) ? { style: s, palette: palette as string } : null;
}
const same = (a: Choice, b: Choice) => (a === 'auto' || b === 'auto' ? a === b : a.style === b.style && a.palette === b.palette);
const parts = (c: Choice) => (c === 'auto' ? { ui_style: 'auto', ui_palette: null } : { ui_style: c.style, ui_palette: c.palette });

function local(): Choice | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === 'auto') return 'auto';
    const t = raw ? (JSON.parse(raw) as Theme) : null;
    return t ? toChoice(t.style, t.palette) : null;
  } catch { return null; } // private mode or a bad value
}
function remember(c: Choice): void {
  try { localStorage.setItem(KEY, c === 'auto' ? 'auto' : JSON.stringify(c)); } catch { /* private mode */ }
}

let cur: Choice = DEFAULT;
/** What this person picked (Auto stays Auto). */
export const savedChoice = (): Choice => cur;

function resolve(c: Choice): Theme {
  if (c !== 'auto') return c;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? AUTO_LIGHT : DEFAULT;
}

/** Put a look on the page: two attributes on <html>, and the browser bar color. */
export function applyTheme(c: Choice): void {
  cur = c;
  const t = resolve(c);
  const root = document.documentElement;
  root.dataset.style = t.style;
  root.dataset.palette = t.palette;
  const bg = PALETTES[t.style].find((p) => p.id === t.palette)?.sw[0];
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
}

let watching = false;
/** Before the first paint: whatever this phone last used. Auto follows light/dark live. */
export function bootTheme(): void {
  applyTheme(local() ?? DEFAULT);
  if (watching) return;
  watching = true;
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (cur === 'auto') applyTheme('auto'); });
}

/** Signed in: the profile's pick wins (it follows the person), else the team default. */
export async function syncTheme(personId: string): Promise<void> {
  // F49: the profile read is the shell's (frame.ts); the team look is asked for only when the
  // profile has no pick and this phone has none either.
  const p = await frameProfile(personId) as { ui_style?: string | null; ui_palette?: string | null } | null;
  let next = toChoice(p?.ui_style, p?.ui_palette);
  if (!next && !local()) {
    const { data, error } = await once('team_look', async () => supabase.rpc('team_look'));
    if (error) return; // offline: keep this phone's look
    const t = (Array.isArray(data) ? data[0] : data) as { ui_style: string | null; ui_palette: string | null } | null;
    next = toChoice(t?.ui_style, t?.ui_palette);
  }
  if (next && !same(next, cur)) { remember(next); applyTheme(next); }
}

/** Me → Appearance: shows at once, saved on this phone and on the person's own profile row. */
export async function saveMyTheme(personId: string, c: Choice): Promise<string | null> {
  remember(c);
  applyTheme(c);
  forgetFrame('profile:' + personId);
  const { error } = await supabase.from('profiles').upsert({ person_id: personId, ...parts(c) }, { onConflict: 'person_id' });
  return error ? 'Saved on this phone only. ' + (navigator.onLine ? 'Try again later.' : 'You are offline.') : null;
}

/** Settings (owner): the look people start with until they pick their own. */
export async function teamTheme(): Promise<Choice> {
  const { data } = await supabase.rpc('team_look');
  const t = (Array.isArray(data) ? data[0] : data) as { ui_style: string | null; ui_palette: string | null } | null;
  return toChoice(t?.ui_style, t?.ui_palette) ?? DEFAULT;
}
export async function saveTeamTheme(c: Choice): Promise<string | null> {
  forgetFrame('team_look');
  const { error } = await supabase.from('settings').update(parts(c)).eq('id', 1);
  return error ? 'That didn\'t save. Try again.' : null;
}
