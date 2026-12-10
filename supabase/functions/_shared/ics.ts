// iCalendar (.ics) feed builder for a crew member's own shoots and edit due dates.
// Pure (no network), tested in ics_test.ts. No prices, nobody else's data.

export type CalItem = {
  id: string;            // ticket id (stable UID)
  part: string;          // shoot | edit | design
  title: string;
  client: string | null;
  day: string | null;    // YYYY-MM-DD
  due: string | null;
  start_time: string | null; // "2 PM", "2:30 PM"
  end_time: string | null;
  est_hours: number;
  place: string | null;
  updated_at: string;
};

/** "2 PM" / "2:30pm" / "14:00" → "140000" (HHMMSS) or null if it can't be read. */
export function parseTime(t: string | null): string | null {
  if (!t) return null;
  const m = t.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? '0');
  const ap = m[3]?.toLowerCase();
  if (ap?.startsWith('p') && h < 12) h += 12;
  if (ap?.startsWith('a') && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}${String(min).padStart(2, '0')}00`;
}

/** Escape text for an ICS property value. */
export function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Fold long lines at 75 octets as RFC 5545 asks. */
function fold(line: string): string {
  if (line.length <= 74) return line;
  const out: string[] = [];
  for (let i = 0; i < line.length; i += 73) out.push((i ? ' ' : '') + line.slice(i, i + 73));
  return out.join('\r\n');
}

const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d+/, '').replace(/Z?$/, 'Z');
const ymd = (d: string) => d.replace(/-/g, '');
function nextDay(d: string): string {
  const x = new Date(d + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}
function addHours(hhmmss: string, hours: number): string {
  const total = Number(hhmmss.slice(0, 2)) * 60 + Number(hhmmss.slice(2, 4)) + Math.round(hours * 60);
  const capped = Math.min(total, 23 * 60 + 59);
  return `${String(Math.floor(capped / 60)).padStart(2, '0')}${String(capped % 60).padStart(2, '0')}00`;
}

// US Central time zone definition so calendar apps place local times correctly.
const VTIMEZONE = [
  'BEGIN:VTIMEZONE', 'TZID:America/Chicago',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0600', 'TZOFFSETTO:-0500', 'TZNAME:CDT', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0600', 'TZNAME:CST', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE',
];

export function buildIcs(personName: string, items: CalItem[]): string {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ninety9 Studios//CrewHub//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(`CrewHub · ${personName}`)}`, 'X-WR-TIMEZONE:America/Chicago', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    ...VTIMEZONE,
  ];
  for (const it of items) {
    const isShoot = it.part === 'shoot';
    const date = isShoot ? it.day : (it.due ?? it.day);
    if (!date) continue;
    const label = isShoot ? 'Shoot' : it.part === 'design' ? 'Design due' : 'Edit due';
    const summary = `${label}: ${it.client ? it.client + ' · ' : ''}${it.title.replace(/ – edit$/, '')}`;
    lines.push('BEGIN:VEVENT', `UID:${it.id}@crewhub.ninety9studios.com`, `DTSTAMP:${stamp(it.updated_at)}`, fold(`SUMMARY:${esc(summary)}`));
    const start = isShoot ? parseTime(it.start_time) : null;
    if (start) {
      const end = parseTime(it.end_time) ?? addHours(start, it.est_hours || 1);
      lines.push(`DTSTART;TZID=America/Chicago:${ymd(date)}T${start}`, `DTEND;TZID=America/Chicago:${ymd(date)}T${end}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${ymd(date)}`, `DTEND;VALUE=DATE:${ymd(nextDay(date))}`);
    }
    if (it.place) lines.push(fold(`LOCATION:${esc(it.place)}`));
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
