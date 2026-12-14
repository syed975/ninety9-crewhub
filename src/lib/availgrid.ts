// Availability blocks, presets and labels (F27). No imports, so tests/crewflow/crewflow_test.ts
// runs it as is. src/lib/crewflow.ts re-exports all of it.

export type Slot = 'free' | 'busy';
export type Slots = Record<string, Slot>;
export type Mode = 'shoot' | 'edit';
export interface DayAvail { slots: Slots; mode: Mode }

export const HOURS = Array.from({ length: 15 }, (_, i) => i + 8); // 8 AM .. 10 PM (the hour that starts at 10 PM)
/** The three blocks a day is split into on a phone. */
export const BLOCKS: { key: string; label: string; hours: number[] }[] = [
  { key: 'am', label: 'Morning', hours: [8, 9, 10, 11] },
  { key: 'pm', label: 'Afternoon', hours: [12, 13, 14, 15, 16] },
  { key: 'eve', label: 'Evening', hours: [17, 18, 19, 20, 21, 22] },
];
export const hourLabel = (x: number) => (x % 12 || 12) + (x < 12 ? 'a' : 'p');

/** A block's state: every hour free / busy / not set, else mixed. */
export function blockState(slots: Slots, hours: number[]): Slot | '' | 'mixed' {
  const v = hours.map((x) => slots[String(x)] ?? '');
  return v.every((s) => s === v[0]) ? v[0] : 'mixed';
}

/** Tap order: not set → free → busy → not set. Mixed goes to free. */
export const nextState = (s: string): Slot | '' => (s === '' ? 'free' : s === 'free' ? 'busy' : s === 'busy' ? '' : 'free');

/** Set these hours to one state (a copy). */
export function paint(slots: Slots, hours: number[], v: Slot | ''): Slots {
  const out = { ...slots };
  for (const x of hours) { if (v) out[String(x)] = v; else delete out[String(x)]; }
  return out;
}

const isWeekend = (ymd: string) => [0, 6].includes(new Date(ymd + 'T12:00:00Z').getUTCDay());

/** "Weekdays after 5 PM, weekends": weekdays 5 PM–11 PM free, Sat/Sun 8 AM–11 PM free. */
export function eveningsWeekends(ymd: string): Slots {
  return paint({}, isWeekend(ymd) ? HOURS : HOURS.filter((x) => x >= 17), 'free');
}

/** "Same as last week": each day copies the day 7 before it (from saved, or from what this
 *  preset already filled in for the first week). Days with nothing a week before are left. */
export function sameAsLastWeek(days: string[], get: (ymd: string) => DayAvail | undefined, minus7: (ymd: string) => string): Record<string, DayAvail> {
  const out: Record<string, DayAvail> = {};
  for (const d of days) {
    const prev = out[minus7(d)] ?? get(minus7(d));
    if (prev && Object.keys(prev.slots).length) out[d] = { slots: { ...prev.slots }, mode: prev.mode };
  }
  return out;
}

/** "5p–10p" style runs; "All day" when 8a–10p are all in. */
export function runs(hours: number[]): string {
  if (HOURS.every((x) => hours.includes(x))) return 'All day';
  const s = [...hours].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(`${hourLabel(s[i])}–${hourLabel(s[j] + 1)}`);
    i = j;
  }
  return out.join(', ');
}

/** Free hours in a day, for "Next week: 4 days set". */
export const freeHours = (a: DayAvail | undefined) => (a ? Object.entries(a.slots).filter(([, v]) => v === 'free').map(([k]) => Number(k)) : []);

export type FreeState = 'free' | 'partial' | 'busy' | 'unset' | 'edit' | 'none';
export const FREE_LABEL: Record<FreeState, string> = {
  free: 'Free', partial: 'Free for part of it', busy: 'Busy then', unset: 'Not set', edit: 'Edits only that day', none: '',
};
export const FREE_TONE: Record<FreeState, string> = { free: 'ok', partial: 'wn', busy: 'dg', unset: '', edit: 'wn', none: '' };
