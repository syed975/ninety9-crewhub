// F57 (0068): .tools/state/calendar-sync.json, written by brain-sync from prod only. The hourly
// Remote helper chat (Google Calendar connector) reads it and keeps Zuhayr's Google Calendar in step:
// one event per key, tagged "[n9:<id>]" in the event description, created / updated / cancelled.
// Rows come from public.cal_events(60): confirmed shoots + Zuhayr's meetings for the next 60 days,
// plus cancelled ones (cancelled: true). No money. Pure, so tests/brain/calendar_test.ts can run it.

const KEY = /^n9:[0-9a-f-]{36}$/;
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?$/;
const cap = (s, n) => (s == null ? null : String(s).slice(0, n));

/** cal_events rows → the file. Rows with a bad key or time are dropped (never guessed). At most 400. */
export function calendarFile(events, now = new Date()) {
  const rows = (Array.isArray(events) ? events : []).filter((e) => e && KEY.test(String(e.key)) && ISO.test(String(e.start)) && ISO.test(String(e.end)));
  return {
    as_of: now.toISOString(),
    source: 'CrewHub prod',
    note: 'Written by Slate (scripts/brain-sync.mjs). For the Remote helper: each event goes on Zuhayr\'s Google Calendar with "[<key>]" '
      + 'on the last line of its description. Find it by that tag; create if missing, update if title/start/end/location/description differ, '
      + 'delete it when cancelled is true. A tagged event in the next 60 days whose key is not in this list: delete it. Never touch untagged events.',
    tz: 'America/Chicago',
    events: rows.slice(0, 400).map((e) => ({
      key: e.key, kind: e.kind === 'meeting' ? 'meeting' : 'shoot', title: cap(e.title, 200), all_day: Boolean(e.all_day),
      start: e.start, end: e.end, location: cap(e.location, 300), description: cap(e.description, 1500), cancelled: Boolean(e.cancelled),
    })),
  };
}
