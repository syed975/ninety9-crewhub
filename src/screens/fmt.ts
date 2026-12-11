// Small date and money formatting shared by the owner screens. Dates go through the one
// Central-time formatter (src/lib/when.ts).
import { at, dayShort } from '../lib/when';

/** "Dec 11" for a day or an instant. */
export const shortDate = (iso: string) => dayShort(iso);

/** "Fri, Dec 11 · 1:30 PM". */
export const dateTime = (iso: string) => at(iso);

export const money = (n: number) => '$' + n.toFixed(2).replace(/\.00$/, '');

// Monday of the week a date falls in (YYYY-MM-DD), used to group hours.
export function weekOf(date: string): string {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
