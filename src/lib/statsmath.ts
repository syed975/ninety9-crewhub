// Stats (F58): the small number and drawing helpers, kept free of imports so the deno tests
// (supabase/functions/_shared/statsmath_test.ts) can load this file as it is.

/** Part of a whole as a whole percent, or null when there's nothing to divide by. */
export function pct(part: number | null | undefined, whole: number | null | undefined): number | null {
  if (part == null || whole == null || !(whole > 0)) return null;
  return Math.round((100 * part) / whole);
}

/** 0..1 for a gauge. Over the goal stays at 1; no goal is 0. */
export function frac(value: number | null | undefined, goal: number | null | undefined): number {
  if (value == null || goal == null || !(goal > 0) || !(value > 0)) return 0;
  return Math.min(1, value / goal);
}

export interface Change { dir: 'up' | 'down' | 'flat' | 'none'; text: string }

/**
 * Change against the previous period: "▲ 25%", "▼ 3", "same", or nothing when there's no
 * previous number. `points` = the numbers are percents already (show the point change, not %).
 */
export function change(now: number | null | undefined, prev: number | null | undefined, points = false): Change {
  if (now == null || prev == null) return { dir: 'none', text: '' };
  const d = now - prev;
  if (Math.abs(d) < 1e-9) return { dir: 'flat', text: 'same' };
  const dir = d > 0 ? 'up' : 'down';
  const arrow = d > 0 ? '▲' : '▼';
  if (points) return { dir, text: `${arrow} ${Math.abs(Math.round(d))} pts` };
  if (prev === 0) return { dir, text: `${arrow} new` };
  return { dir, text: `${arrow} ${Math.abs(Math.round((100 * d) / Math.abs(prev)))}%` };
}

/** "$12,400", "-$300", or "—". */
export function usd(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return '—';
  const s = '$' + Math.round(Math.abs(n)).toLocaleString('en-US');
  return n < 0 ? '-' + s : s;
}

/** "$12.4K" for gauge labels; under $1,000 stays whole. */
export function usdShort(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return '—';
  const a = Math.abs(n);
  const s = a >= 1e6 ? (a / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M'
    : a >= 1000 ? (a / 1000).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'K' : String(Math.round(a));
  return (n < 0 ? '-$' : '$') + s;
}

/**
 * SVG path for a gauge arc: a half circle from the left (0) to the right (1), centre (cx, cy),
 * radius r, filled up to f (0..1). f = 0 gives an empty string.
 */
export function arc(f: number, cx = 60, cy = 60, r = 50): string {
  const t = Math.max(0, Math.min(1, f));
  if (t === 0) return '';
  const a = Math.PI * (1 - t); // 180° at 0, 0° at 1
  const x = cx + r * Math.cos(a);
  const y = cy - r * Math.sin(a);
  return `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${round2(x)} ${round2(y)}`;
}

/** Where a tick for f (0..1) sits on the arc: [x, y]. */
export function arcPoint(f: number, cx = 60, cy = 60, r = 50): [number, number] {
  const a = Math.PI * (1 - Math.max(0, Math.min(1, f)));
  return [round2(cx + r * Math.cos(a)), round2(cy - r * Math.sin(a))];
}

/** Sparkline points ("x,y x,y ...") in a w × h box; nulls count as 0. Flat series sit in the middle. */
export function spark(values: (number | null | undefined)[], w = 80, h = 24): string {
  const v = values.map((x) => (x == null || !isFinite(x) ? 0 : x));
  if (!v.length) return '';
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const step = v.length > 1 ? w / (v.length - 1) : 0;
  return v.map((x, i) => `${round2(i * step)},${round2(hi === lo ? h / 2 : h - 2 - ((x - lo) / (hi - lo)) * (h - 4))}`).join(' ');
}

const round2 = (n: number) => Math.round(n * 100) / 100;
