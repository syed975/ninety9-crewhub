// Job brief helpers with no imports, so the Deno test (tests/brief/briefpkg_test.ts) runs them as is.
//
//   pkgDeliverables()  a price-book package's "includes" text → deliverable rows (+ revisions,
//                      captions). The brain's Pricing/price-book.json is the source; the app
//                      reads it from price_book (owner only). Nothing about price comes along.
//   callTime()         the call time crew see: shoots.call_time, else start minus arrive_early.
//   delivLine()        one deliverable as a short line: "5 Short form · 15-60 sec · 9:16 · MP4".

export const KINDS = ['Photos', 'Short form', 'Long form', 'Graphics', 'Raw'] as const;
export const ASPECTS = ['9:16', '16:9', '1:1', '4:5'] as const;
export type DelivKind = typeof KINDS[number];
export interface Deliverable { kind: DelivKind; count?: string; length?: string; aspect?: string; format?: string }

export interface PkgFill { deliverables: Deliverable[]; revisions?: number; captions?: boolean }

/** "3-hr on-site shoot, 1 intro video 60–90 sec, 4 reels, 15 edited photos, 2 revision rounds" → rows. */
export function pkgDeliverables(includes: string): PkgFill {
  const out: PkgFill = { deliverables: [] };
  const add = (d: Deliverable) => out.deliverables.push(d);
  for (const raw of includes.split(/,|\s\+\s/)) {
    const p = raw.trim();
    if (!p) continue;
    let m: RegExpExecArray | null;
    if ((m = /(\d+)\s+revision rounds?/i.exec(p))) { out.revisions = Number(m[1]); continue; }
    if (/captions/i.test(p)) out.captions = true;
    if ((m = /(\d+)\s+headshots?/i.exec(p))) { add({ kind: 'Photos', count: m[1], aspect: '4:5', format: 'Headshots, JPG retouched' }); continue; }
    if ((m = /(\d+(?:[–-]\d+)?)\s+(?:edited\s+)?(?:HDR\s+)?(?:[a-z/]+\s+)?photos?\b/i.exec(p))) { add({ kind: 'Photos', count: m[1], format: 'JPG, edited' }); continue; }
    if ((m = /(\d+(?:–\d+)?)-?\s*sec\s+walkthrough reel/i.exec(p))) { add({ kind: 'Short form', count: '1', length: `${m[1]} sec walkthrough`, aspect: '9:16', format: 'MP4' }); continue; }
    if ((m = /(\d+)\s+(?:[a-z-]+\s+)?reels?(?:\s*\(([^)]+)\))?/i.exec(p))) { add({ kind: 'Short form', count: m[1], ...(m[2] ? { length: m[2] } : {}), aspect: '9:16', format: 'MP4' }); continue; }
    if ((m = /(\d+)\s+(?:[a-z]+\s+){0,2}videos?\s+([\d–-]+\s*(?:sec|min))/i.exec(p))) { add({ kind: 'Long form', count: m[1], length: m[2], aspect: '16:9', format: 'MP4' }); continue; }
    if (/drone/i.test(p)) { add({ kind: 'Photos', format: 'Drone exteriors' }); continue; }
    if (/^photos?$/i.test(p)) add({ kind: 'Photos', format: 'JPG, edited' });
  }
  return out;
}

/** "1:30 PM" → minutes after midnight (a bare 1-6 is afternoon, like readTime in when.ts). */
function minutes(t: string | null | undefined): number | null {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(a|p)?/.exec((t ?? '').toLowerCase());
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = m[2] ? Number(m[2]) : 0;
  if (m[3] === 'p' && hh < 12) hh += 12;
  else if (m[3] === 'a' && hh === 12) hh = 0;
  else if (!m[3] && hh >= 1 && hh <= 6) hh += 12;
  return hh > 23 || mm > 59 ? null : hh * 60 + mm;
}
const fmt = (n: number) => { const h = Math.floor(n / 60), m = n % 60; return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };

/** The call time: set by Zuhayr, else the start minus arrive_early minutes. null when neither. */
export function callTime(call: string | null | undefined, start: string | null | undefined, early?: number | null): { time: string; how: string } | null {
  if (call) return { time: call, how: start ? `start ${start}` : '' };
  const s = minutes(start);
  if (s === null) return null;
  if (!early) return { time: start!, how: 'start time' };
  return { time: fmt(Math.max(0, s - early)), how: `${early} min before the ${start} start` };
}

/** "5 Short form · 15-60 sec · 9:16 · MP4 1080x1920" */
export function delivLine(d: Deliverable): string {
  return [d.count ? `${d.count} ${d.kind}` : d.kind, d.length, d.aspect, d.format].filter(Boolean).join(' · ');
}

/** "5 short form, 15 photos" for one-line summaries. Raw is left out (it's always there). */
export function delivShort(list: Deliverable[] | undefined): string {
  return (list ?? []).filter((d) => d.kind !== 'Raw').map((d) => (d.count ? `${d.count} ` : '') + d.kind.toLowerCase() + (d.aspect ? ` ${d.aspect}` : '')).join(', ');
}
