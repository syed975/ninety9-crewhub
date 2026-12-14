// Zuhayr's private .ics feed (F57, 0068): the events cal_events() gives (confirmed shoots + his
// meetings for the next 60 days, no money) as an iCalendar file. Pure (no network), tested in
// calfeed_test.ts. Cancelled events go out as STATUS:CANCELLED so subscribed calendars drop them.
import { esc } from './ics.ts';

export type CalEvent = {
  key: string;            // "n9:<shoot or meeting id>"
  kind: 'shoot' | 'meeting';
  title: string;
  all_day: boolean;
  start: string;          // "2026-12-14T14:00:00-06:00", or "2026-12-14" when all_day
  end: string;
  location: string | null;
  description: string | null;
  cancelled: boolean;
  updated?: string | null;
};

/** Fold long lines at 75 octets (RFC 5545), counting bytes so a multi-byte character is never split. */
export function fold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/** "2026-12-14T14:00:00-06:00" → "20261214T200000Z" (UTC). null if it doesn't read. */
export function utc(iso: string): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

const ymd = (d: string) => d.slice(0, 10).replace(/-/g, '');
const KEY = /^n9:[0-9a-f-]{36}$/;

export function buildFeed(events: CalEvent[], now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ninety9 Studios//Slate//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Slate · Zuhayr', 'X-WR-TIMEZONE:America/Chicago', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
  ];
  for (const e of events) {
    if (!e || !KEY.test(e.key)) continue;
    const start = e.all_day ? ymd(e.start) : utc(e.start);
    const end = e.all_day ? ymd(e.end) : utc(e.end);
    if (!start || !end || !/^\d{8}/.test(start)) continue;
    lines.push('BEGIN:VEVENT', `UID:${e.key.slice(3)}@crewhub.ninety9studios.com`, `DTSTAMP:${(e.updated && utc(e.updated)) || stamp}`,
      e.all_day ? `DTSTART;VALUE=DATE:${start}` : `DTSTART:${start}`,
      e.all_day ? `DTEND;VALUE=DATE:${end}` : `DTEND:${end}`,
      fold(`SUMMARY:${esc(e.title)}`));
    if (e.location) lines.push(fold(`LOCATION:${esc(e.location)}`));
    lines.push(fold(`DESCRIPTION:${esc(`${e.description ?? ''}\n[${e.key}]`.trim())}`));
    lines.push(e.cancelled ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

/** The token from "/functions/v1/calendar-feed/<token>.ics". null unless it's 48 hex characters. */
export function feedToken(pathname: string): string | null {
  const last = (pathname.split('/').pop() ?? '').replace(/\.ics$/i, '').toLowerCase();
  return /^[0-9a-f]{48}$/.test(last) ? last : null;
}
