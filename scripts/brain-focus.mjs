// F72 (0086): the two brain parts behind Zuhayr's Home.
//   focusFrom()    Sales/Zuhayr focus list.md → { updated, updated_at, items: [{ n, title, detail }] }
//                  (max 5, in the file's order). Home's "Needs you" shows ONLY these.
//   decidedFrom()  Logs/<day>.md (today and yesterday) → the lines where an agent decided something
//                  ("decided", "marked Lost", "booked", "released", "quoted", "approved", "skipped"):
//                  [{ agent, at, text }], last 48 hours, newest first, max 20. Info only on Home.
// Both pure (text in, data out) so tests/brain/focus_test.ts runs them without a brain checkout.
// buildSnapshot() (brain-snapshot.mjs) puts them in the snapshot as `focus` and `decided`.
import { centralIso, frontMatter, plainMd } from './brain-snapshot.mjs';

export const FOCUS_FILE = ['Sales', 'Zuhayr focus list.md'];
export const FOCUS_MAX = 5;
export const DECIDED_MAX = 20;
const DECIDED_HOURS = 48;

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/**
 * The focus list. Format (brain, written by BRAIN):
 *   ---
 *   updated: 2026-12-22 8:00 PM (BRAIN). Max 5 items, ranked by $. ...
 *   ---
 *   # heading
 *   1. **Title** rest of the line (the detail)
 *   2. ...
 *   Not on this list anymore (...): ...      ← anything after the list is ignored
 * Struck-through (~~...~~) or ticked ([x]) items are done and left out.
 * @param {string | null | undefined} text
 */
export function focusFrom(text) {
  if (!text) return null;
  const { fm, body } = frontMatter(String(text));
  // "2026-12-22 8:00 PM (BRAIN). Max 5 items ..." → "2026-12-22 8:00 PM (BRAIN)"
  const updated = fm.updated ? cut(plainMd(fm.updated.split(/\.\s/)[0]).replace(/\.$/, ''), 80) : null;
  const m = /^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2}\s*[AP]M)/i.exec(fm.updated ?? '');
  const updatedAt = m ? centralIso(m[1], m[2]) : /^\d{4}-\d{2}-\d{2}$/.test(fm.updated ?? '') ? centralIso(fm.updated, '12:00 AM') : null;

  const items = [];
  let cur = null;
  let started = false;
  for (const line of body.split(/\r?\n/)) {
    const it = /^\s{0,3}\d+[.)]\s+(.+)$/.exec(line);
    if (it) {
      started = true;
      cur = { raw: it[1].trim() };
      items.push(cur);
      continue;
    }
    if (!started) continue;
    if (!line.trim()) { cur = null; continue; }
    // An indented line under an item belongs to it; anything else ends the list.
    if (cur && /^\s{2,}\S/.test(line) && !/^\s*#/.test(line)) { cur.raw += ' ' + line.trim(); continue; }
    break;
  }

  const out = [];
  for (const { raw } of items) {
    if (/^\[x\]/i.test(raw) || /^~~.*~~[.\s]*$/.test(raw)) continue;
    const clean = raw.replace(/~~[^~]*~~/g, '').replace(/^\[ \]\s*/, '').trim();
    const b = /^\*\*(.+?)\*\*\s*(.*)$/.exec(clean);
    const title = plainMd(b ? b[1] : clean).replace(/[:.]\s*$/, '').trim();
    const detail = b ? plainMd(b[2]).replace(/^[:.\-–—]\s*/, '').trim() : '';
    if (!title) continue;
    out.push({ n: out.length + 1, title: cut(title, 200), detail: detail ? cut(detail, 500) : null });
    if (out.length >= FOCUS_MAX) break;
  }
  return { updated, updated_at: updatedAt, items: out };
}

// A decision word, as a whole word. "Booked: 0" style counts don't count (see isCount).
const WORDS = /\b(decided|marked\s+(?:as\s+)?lost|booked|released|quoted|approved|skipped)\b/gi;
/** "Booked: 0", "**Booked: 0**", "booked 3" (a tally, not a decision). */
const isCount = (line, at, len) => /^\**\s*:?\s*\**\s*\d/.test(line.slice(at + len));

/** Does this log line record a decision? */
export function isDecision(line) {
  for (const m of String(line).matchAll(WORDS)) if (!isCount(line, m.index, m[0].length)) return true;
  return false;
}

/**
 * Decision lines from daily logs. days: [{ day: 'YYYY-MM-DD', text }]. Sections start with
 * "## <Agent>[ (x)], <h:mm AM>[ anything]"; every line in a section gets that time.
 * @param {{ day: string, text: string | null }[]} days
 * @param {Date} now
 */
export function decidedFrom(days, now = new Date()) {
  const since = now.getTime() - DECIDED_HOURS * 3600e3;
  const seen = new Set();
  const out = [];
  for (const { day, text } of days) {
    if (!text) continue;
    let agent = null;
    let at = null;
    for (const line of String(text).split(/\r?\n/)) {
      if (/^#{1,2}\s/.test(line)) {
        const h = /^## (.+?)(?: \([^)]*\))?, (\d{1,2}:\d{2}\s*[AP]M)\b/i.exec(line);
        agent = h ? plainMd(h[1]) : null;
        at = h ? centralIso(day, h[2]) : null;
        continue;
      }
      if (!agent || !at) continue;
      const t = Date.parse(at);
      if (!(t >= since) || t > now.getTime() + 3600e3) continue;
      const body = line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim();
      if (!body || !isDecision(body)) continue;
      const plain = cut(plainMd(body), 300);
      const key = agent + '|' + plain;
      if (seen.has(key)) continue; // a section restored twice in the same file
      seen.add(key);
      out.push({ agent: cut(agent, 60), at, text: plain });
    }
  }
  // Newest first; same time keeps file order (sort is stable).
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, DECIDED_MAX);
}

/** Shape check for the two parts (validateSnapshot calls this). Returns problems; empty = OK. */
export function validateFocus(s) {
  const bad = [];
  const f = s?.focus;
  if (f !== null && f !== undefined) {
    if (typeof f !== 'object' || !Array.isArray(f.items)) bad.push('focus.items is not a list');
    else {
      if (f.items.length > FOCUS_MAX) bad.push('focus has more than 5 items');
      f.items.forEach((x, i) => {
        if (typeof x.title !== 'string' || !x.title) bad.push(`focus.items[${i}].title`);
        if (x.detail !== null && typeof x.detail !== 'string') bad.push(`focus.items[${i}].detail`);
        if (typeof x.n !== 'number') bad.push(`focus.items[${i}].n`);
      });
    }
  }
  if (s?.decided !== undefined) {
    if (!Array.isArray(s.decided)) bad.push('decided is not a list');
    else s.decided.forEach((x, i) => {
      for (const k of ['agent', 'at', 'text']) if (typeof x[k] !== 'string' || !x[k]) bad.push(`decided[${i}].${k}`);
    });
  }
  return bad;
}
