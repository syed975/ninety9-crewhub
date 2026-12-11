// The app's look: a named style (layout, fonts, effects) and a color palette, the same set as
// Zuhayr's Command Center dashboard. Both are plain CSS classes on <html>:
//   st-<style>  from src/styles/theme/st-<style>.css (tokyo is in the main bundle, the rest load
//               on demand so the first paint stays small)
//   pal-<name>  from src/styles/theme/palettes.css ("auto" = no class: the style's own colors)
// No style strings are built at runtime (the site's CSP blocks inline styles).
//
// Where the choice is kept: this phone (localStorage, applied before the first paint), and the
// person's profile row (profiles.ui_style / ui_color, 0026) so it follows them to other devices.
// People who never picked one get the team default Zuhayr sets in Settings (team_style()).
import { supabase } from './supabase';

export interface StyleDef { id: string; name: string; group: string; bg: string }

// Same ids, names and groups as the Command Center's kept styles. bg = browser bar color.
export const STYLES: StyleDef[] = [
  { id: 'tokyo', name: 'Neon Tokyo', group: 'Favorites', bg: '#07020f' },
  { id: 'blackout', name: 'Blackout', group: 'Favorites', bg: '#000000' },
  { id: 'y2k', name: 'Y2K chrome', group: 'Dark', bg: '#05060b' },
  { id: 'pe', name: 'PE terminal', group: 'Dark', bg: '#020507' },
  { id: 'hudviolet', name: 'HUD violet', group: 'Dark', bg: '#07040d' },
  { id: 'dropday', name: 'Drop day (streetwear)', group: 'Dark', bg: '#0e0e0e' },
  { id: 'coderain', name: 'Code rain', group: 'Dark', bg: '#010a03' },
  { id: 'observatory', name: 'Observatory', group: 'Dark', bg: '#05070f' },
  { id: 'nightgarden', name: 'Night garden', group: 'Dark', bg: '#07100b' },
  { id: 'cognac', name: 'Cognac lounge', group: 'Dark', bg: '#0f0a07' },
  { id: 'abyss', name: 'Abyss', group: 'Dark', bg: '#00070b' },
  { id: 'concrete', name: 'Concrete + safety orange', group: 'Dark', bg: '#161616' },
  { id: 'basicdark', name: 'Basic dark', group: 'Basic', bg: '#121212' },
  { id: 'basicblue', name: 'Basic blue', group: 'Basic', bg: '#0f1420' },
];

// Color swatches (Command Center THEMES). "auto" uses the style's own colors.
export const COLORS: { id: string; name: string }[] = [
  { id: 'auto', name: "Style's own colors" }, { id: 'corpo', name: 'Corpo gold' }, { id: 'hazardy', name: 'Hazard yellow' },
  { id: 'hazard', name: 'Hazard green' }, { id: 'purple', name: 'Purple' }, { id: 'green', name: 'Green' },
  { id: 'blue', name: 'Blue' }, { id: 'red', name: 'Red' }, { id: 'gold', name: 'Gold' }, { id: 'white', name: 'White' },
];

export const DEFAULT_STYLE = 'tokyo';
export const DEFAULT_COLOR = 'auto';

// Each non-default style's CSS (and its fonts) is its own chunk, fetched when first used.
const LOADERS: Record<string, () => Promise<unknown>> = {
  blackout: () => import('../styles/theme/st-blackout.css'),
  y2k: () => import('../styles/theme/st-y2k.css'),
  pe: () => import('../styles/theme/st-pe.css'),
  hudviolet: () => import('../styles/theme/st-hudviolet.css'),
  dropday: () => import('../styles/theme/st-dropday.css'),
  coderain: () => import('../styles/theme/st-coderain.css'),
  observatory: () => import('../styles/theme/st-observatory.css'),
  nightgarden: () => import('../styles/theme/st-nightgarden.css'),
  cognac: () => import('../styles/theme/st-cognac.css'),
  abyss: () => import('../styles/theme/st-abyss.css'),
  concrete: () => import('../styles/theme/st-concrete.css'),
  basicdark: () => import('../styles/theme/st-basicdark.css'),
  basicblue: () => import('../styles/theme/st-basicblue.css'),
};

const KEY_STYLE = 'crewhub-style';
const KEY_COLOR = 'crewhub-color';
const okStyle = (s: unknown): s is string => typeof s === 'string' && STYLES.some((x) => x.id === s);
const okColor = (c: unknown): c is string => typeof c === 'string' && COLORS.some((x) => x.id === c);

let cur = { style: DEFAULT_STYLE, color: DEFAULT_COLOR };
let applying = 0;

export const currentTheme = () => ({ ...cur });

function local(): { style: string | null; color: string | null } {
  try { return { style: localStorage.getItem(KEY_STYLE), color: localStorage.getItem(KEY_COLOR) }; } catch { return { style: null, color: null }; }
}

/** Put a look on the page. The class switches only once the style's CSS has arrived. */
export async function applyTheme(style: string, color: string): Promise<void> {
  const s = okStyle(style) ? style : DEFAULT_STYLE;
  const c = okColor(color) ? color : DEFAULT_COLOR;
  cur = { style: s, color: c };
  const n = ++applying;
  try { await LOADERS[s]?.(); } catch { /* offline and never loaded: keep the current look */ }
  if (n !== applying) return; // a newer choice won
  const root = document.documentElement;
  for (const k of [...root.classList]) if (k.startsWith('st-') || k.startsWith('pal-')) root.classList.remove(k);
  root.classList.add('st-' + s);
  if (c !== 'auto') root.classList.add('pal-' + c);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', STYLES.find((x) => x.id === s)!.bg);
  rain(s === 'coderain');
}

/** Before the first paint: whatever this phone last used. */
export function bootTheme(): void {
  const l = local();
  void applyTheme(l.style ?? DEFAULT_STYLE, l.color ?? DEFAULT_COLOR);
}

function remember(style: string, color: string): void {
  try { localStorage.setItem(KEY_STYLE, style); localStorage.setItem(KEY_COLOR, color); } catch { /* private mode */ }
}

/** Signed in: the profile's pick wins (it follows the person), else the team default. */
export async function syncTheme(personId: string): Promise<void> {
  const [mine, team] = await Promise.all([
    supabase.from('profiles').select('ui_style, ui_color').eq('person_id', personId).maybeSingle(),
    supabase.rpc('team_style'),
  ]);
  const p = mine.data as { ui_style: string | null; ui_color: string | null } | null;
  const t = (Array.isArray(team.data) ? team.data[0] : team.data) as { ui_style: string | null; ui_color: string | null } | null;
  if (mine.error && team.error) return; // offline: keep this phone's look
  const l = local();
  let next: { style: string; color: string } | null = null;
  if (okStyle(p?.ui_style)) next = { style: p!.ui_style!, color: okColor(p?.ui_color) ? p!.ui_color! : DEFAULT_COLOR };
  else if (!l.style && okStyle(t?.ui_style)) next = { style: t!.ui_style!, color: okColor(t?.ui_color) ? t!.ui_color! : DEFAULT_COLOR };
  if (next && (next.style !== cur.style || next.color !== cur.color)) { remember(next.style, next.color); await applyTheme(next.style, next.color); }
}

/** Me: pick a look. Shows at once, saved on this phone and on the person's profile. */
export async function saveMyTheme(personId: string, style: string, color: string): Promise<string | null> {
  remember(style, color);
  await applyTheme(style, color);
  const { error } = await supabase.from('profiles').upsert({ person_id: personId, ui_style: style, ui_color: color }, { onConflict: 'person_id' });
  return error ? 'Saved on this phone only. ' + (navigator.onLine ? 'Try again later.' : 'You are offline.') : null;
}

/** Settings (owner): the look new people start with. */
export async function teamTheme(): Promise<{ style: string; color: string }> {
  const { data } = await supabase.rpc('team_style');
  const t = (Array.isArray(data) ? data[0] : data) as { ui_style: string | null; ui_color: string | null } | null;
  return { style: okStyle(t?.ui_style) ? t!.ui_style! : DEFAULT_STYLE, color: okColor(t?.ui_color) ? t!.ui_color! : DEFAULT_COLOR };
}
export async function saveTeamTheme(style: string, color: string): Promise<string | null> {
  const { error } = await supabase.from('settings').update({ ui_style: style, ui_color: color }).eq('id', 1);
  return error ? 'That didn\'t save. Try again.' : null;
}

// ------------------------------------------------------------ Code rain (coderain style only)
// A canvas behind the app, ~14 frames a second. Off with reduced motion and in other styles.
let rainStop: (() => void) | null = null;
function rain(on: boolean): void {
  rainStop?.(); rainStop = null;
  if (!on || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.createElement('canvas');
  c.className = 'n9rain';
  c.setAttribute('aria-hidden', 'true');
  document.body.prepend(c);
  const ctx = c.getContext('2d');
  if (!ctx) { c.remove(); return; }
  const chars = 'ナインティ9ニ01アカサタハマヤラワ';
  let cols: number[] = [];
  const size = () => {
    c.width = window.innerWidth; c.height = window.innerHeight;
    cols = Array.from({ length: Math.ceil(c.width / 16) }, () => Math.random() * c.height);
  };
  size();
  window.addEventListener('resize', size);
  let raf = 0, last = 0;
  const frame = (t: number) => {
    raf = requestAnimationFrame(frame);
    if (t - last < 70 || document.hidden) return;
    last = t;
    ctx.fillStyle = 'rgba(1,10,3,.14)'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#33ff77'; ctx.font = '14px monospace';
    cols.forEach((y, i) => { ctx.fillText(chars[Math.floor(Math.random() * chars.length)], i * 16, y); cols[i] = y > c.height && Math.random() > 0.97 ? 0 : y + 16; });
  };
  raf = requestAnimationFrame(frame);
  rainStop = () => { cancelAnimationFrame(raf); window.removeEventListener('resize', size); c.remove(); };
}
