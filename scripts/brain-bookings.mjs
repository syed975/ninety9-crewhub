// Booking proposals from the brain (0052), read by brain-sync and sent to
// booking_proposals_import(). No dependencies. Three places, all cheap (a few small files):
//
//   Closer/Deals.md            table rows whose Stage is Yes / Approved / Signed / Deposit /
//                              Booked and whose Date cell has an explicit date (12/21, Dec 21,
//                              2026-12-21), with the time when there is one   → "Deal Desk"
//   Handoffs/*.md              open notes to Deal Desk (type deal-update) whose Stage line says
//                              yes / asked to book / asked to pay / booked, with a date on the
//                              "Date / time / place" line                      → "Deal Desk"
//   .tools/state/booking-proposals.json   an outside scanner's rows: { "rows": [ { source, who, said,
//                              date, time, place, type, kind_of, seen_at, confidence } ] } (a bare array
//                              works too). source: Messages (default), WhatsApp, Gmail, Thumbtack,
//                              Instagram or Slack (F57); kind_of: shoot | edit | retainer | meeting.
//                              confidence CONFIRMED / REQUEST (0054): CONFIRMED can be auto-booked.
//
// Anything without a clear date is skipped (never guessed). The database checks every row again
// (dates, lengths, the 300-character quote) and drops ones it already has or that are on the
// schedule already. Nothing here writes to the brain.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { centralDay, frontMatter } from './brain-snapshot.mjs';

const YES = /\b(yes|approved|signed|deposit|booked|asked to book|asked to pay)\b/i;
// F64: a deal already filmed, delivered or paid isn't a booking to propose (Deals.md keeps old rows).
const DONE = /\b(filmed|shot|delivered|closed[- ]?out|paid in full)\b/i;
/** True when the stage or what was said shows the job is past booking, or its date is before today. */
export const pastDeal = (stage, said, date, today) => DONE.test(stage) || DONE.test(said) || date < today;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const cap = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const short = (s) => createHash('sha1').update(s).digest('hex').slice(0, 16);
const plain = (s) => String(s ?? '').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, (_, p) => p.split('/').pop())
  .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1').replace(/\*\*|`/g, '').trim();

/**
 * The first explicit date in a cell, as YYYY-MM-DD, or null. "12/21", "Mon 12/21 1 PM", "Dec 21",
 * "2026-12-21". A date with no year is this year's, unless that's more than 60 days ago: then it's
 * next year's. ("12/12" on 12/14 is two days ago, not next December; past dates are dropped later.)
 */
export function findDate(text, today) {
  const s = String(text ?? '');
  let m = /\b(20\d\d)-(\d\d)-(\d\d)\b/.exec(s);
  if (m) return valid(+m[1], +m[2], +m[3]);
  let mo, d, y = null;
  if ((m = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(s))) { mo = +m[1]; d = +m[2]; if (m[3]) y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; }
  else if ((m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(s))) { mo = MONTHS.indexOf(m[1].toLowerCase()) + 1; d = +m[2]; }
  else return null;
  if (y) return valid(y, mo, d);
  const ty = +today.slice(0, 4);
  const iso = valid(ty, mo, d);
  if (!iso) return null;
  const cutoff = new Date(Date.parse(today + 'T12:00:00Z') - 60 * 864e5).toISOString().slice(0, 10);
  return iso >= cutoff ? iso : valid(ty + 1, mo, d);
}
function valid(y, mo, d) {
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return dt.toISOString().slice(0, 10);
}

/** "7 PM", "4:15 PM", "6–10 PM" → the first time, or null. */
export function findTime(text) {
  const m = /\b(\d{1,2}(?::\d{2})?)\s*(?:[–-]\s*\d{1,2}(?::\d{2})?\s*)?(am|pm)\b/i.exec(String(text ?? ''));
  return m ? `${m[1]} ${m[2].toUpperCase()}` : null;
}

/** Closer/Deals.md → rows. Each table with Client, Stage and Date columns is read. */
export function dealsRows(md, today) {
  const out = [];
  let cols = null;
  for (const line of String(md ?? '').split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) { cols = null; continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    const low = cells.map((c) => c.toLowerCase());
    if (low.includes('client') && low.includes('stage') && low.includes('date')) { cols = low; continue; }
    if (!cols) continue;
    const get = (k) => cells[cols.indexOf(k)] ?? '';
    const stage = plain(get('stage'));
    if (!/^(yes|approved|signed|deposit|booked)\b/i.test(stage)) continue;
    const date = findDate(get('date'), today);
    if (!date) continue;
    const raw = plain(get('client'));
    const client = cap(raw.replace(/\s*\(.*$/, ''), 120);
    if (!client) continue;
    const said = cap(`${stage} · ${plain(get('date'))}${/\(/.test(raw) ? ' · ' + raw.replace(/^[^(]*\(/, '').replace(/\)\s*$/, '') : ''}`, 300);
    if (pastDeal(stage, said, date, today)) continue;
    out.push({ source: 'Deal Desk', id: 'deals:' + short(client.toLowerCase() + '|' + date), client, date, time: findTime(get('date')), said });
  }
  return out;
}

/** One open "Deal update" handoff to Deal Desk → a row, or null. */
export function handoffRow(file, text, today) {
  const { fm, body } = frontMatter(text);
  if (!/^deal desk$/i.test(fm.to ?? '') || (fm.status ?? '').toLowerCase() !== 'open') return null;
  const field = (name) => {
    const m = new RegExp(`\\*\\*${name}[^*]*:\\*\\*\\s*(.*)`, 'i').exec(body);
    return m ? plain(m[1]) : '';
  };
  const stage = field('Stage');
  if (!stage || /quoted \/ yes/i.test(stage) || !YES.test(stage)) return null; // the template's own list isn't an answer
  const when = field('Date / time / place');
  const date = findDate(when, today);
  const client = cap(field('Client').replace(/\s*\(.*$/, '').split(',')[0], 120);
  if (!date || !client) return null;
  if (pastDeal(stage, when, date, today)) return null;
  return { source: 'Deal Desk', id: 'handoff:' + cap(file, 180), client, date, time: findTime(when), said: cap(`${stage} · ${when}`, 300) };
}

/** CONFIRMED / REQUEST from the row's confidence (or status / kind) field, else null. */
export function confidenceOf(r) {
  const v = String(r?.confidence ?? r?.status ?? r?.kind ?? '').trim().toUpperCase();
  return v === 'CONFIRMED' || v === 'REQUEST' ? v : null;
}

/** The scanner's sources (F57: it also reads Gmail, Thumbtack, Instagram and Slack). A row without one is Messages. */
export const SCANNER_SOURCES = ['Messages', 'WhatsApp', 'Gmail', 'Thumbtack', 'Instagram', 'Slack'];
const KINDS_OF = ['shoot', 'edit', 'retainer', 'meeting'];

/** The outside scanner's file: rows from its sources only, each field trimmed and capped. kind_of only when one of the four. */
export function messageRows(json) {
  const rows = Array.isArray(json) ? json : Array.isArray(json?.rows) ? json.rows : [];
  return rows.filter((r) => r && typeof r === 'object' && SCANNER_SOURCES.includes(r.source ?? 'Messages')).slice(0, 200).map((r) => {
    const kindOf = String(r.kind_of ?? '').trim().toLowerCase();
    return {
      source: r.source ?? 'Messages', id: r.id ? cap(r.id, 200) : undefined, who: cap(r.who, 120), said: cap(r.said, 300), date: cap(r.date, 10),
      time: cap(r.time, 20) || null, place: cap(r.place, 300) || null, type: cap(r.type, 60) || null, seen_at: cap(r.seen_at, 40) || null,
      confidence: confidenceOf(r), ...(KINDS_OF.includes(kindOf) ? { kind_of: kindOf } : {}),
    };
  }).filter((r) => r.who && /^\d{4}-\d{2}-\d{2}$/.test(r.date));
}

/** Everything the brain proposes. `messages` is kept apart: real people's words, prod only. */
export async function brainBookings(brain, now = new Date()) {
  const today = centralDay(now);
  const deals = [];
  try { deals.push(...dealsRows(await readFile(join(brain, 'Closer', 'Deals.md'), 'utf8'), today)); } catch { /* no deal board */ }
  let names = [];
  try { names = (await readdir(join(brain, 'Handoffs'))).filter((n) => n.endsWith('.md')); } catch { /* none */ }
  for (const n of names) {
    let text;
    try { text = await readFile(join(brain, 'Handoffs', n), 'utf8'); } catch { continue; }
    if (!/^to:\s*deal desk/im.test(text)) continue;
    const r = handoffRow(n, text, today);
    if (r) deals.push(r);
  }
  let messages = [];
  try { messages = messageRows(JSON.parse(await readFile(join(brain, '.tools', 'state', 'booking-proposals.json'), 'utf8'))); } catch { /* no file */ }
  return { deals: deals.filter((r) => r.date >= today), messages };
}
