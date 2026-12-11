// Sort for owner / partner lists (Jobs → All tickets, Schedule list): client, date, status or
// person. The pick is kept on this device per list (localStorage), so it's the same next time.
import { h } from './dom';

export type SortBy = 'client' | 'date' | 'status' | 'person';
export const SORTS: [SortBy, string][] = [['client', 'Client'], ['date', 'Date'], ['status', 'Status'], ['person', 'Person']];
const KEY = (list: string) => `slate-sort:${list}`;

export function savedSort(list: string, fallback: SortBy = 'client'): SortBy {
  try {
    const v = localStorage.getItem(KEY(list)) as SortBy | null;
    return v && SORTS.some(([k]) => k === v) ? v : fallback;
  } catch { return fallback; }
}
function saveSort(list: string, by: SortBy): void {
  try { localStorage.setItem(KEY(list), by); } catch { /* private mode */ }
}

export interface Sortable { client: string; date: string | null; status: string; person: string }
const STATUS_ORDER: Record<string, number> = { open: 0, tentative: 0, grabbed: 1, scheduled: 1, in_progress: 2, done: 3 };

/** Stable sort by the pick, then by date. Empty dates and "No client" / no one go last. */
export function sortBy<T>(list: T[], by: SortBy, key: (x: T) => Sortable): T[] {
  const last = (s: string) => !s || s === 'No client' || s === 'No one yet';
  const cmp = (a: Sortable, b: Sortable): number => {
    const d = (a.date ?? '9999').localeCompare(b.date ?? '9999');
    switch (by) {
      case 'client': return Number(last(a.client)) - Number(last(b.client)) || a.client.localeCompare(b.client) || d;
      case 'status': return (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || d;
      case 'person': return Number(last(a.person)) - Number(last(b.person)) || a.person.localeCompare(b.person) || d;
      default: return d || a.client.localeCompare(b.client);
    }
  };
  return list.map((x) => [x, key(x)] as const).sort((a, b) => cmp(a[1], b[1])).map(([x]) => x);
}

/** The "Sort" menu. onChange redraws the list. */
export function sortMenu(list: string, by: SortBy, onChange: (by: SortBy) => void): HTMLElement {
  const sel = h('select', { 'aria-label': 'Sort by' }, ...SORTS.map(([k, label]) => {
    const o = h('option', { value: k }, label) as HTMLOptionElement; o.selected = k === by; return o;
  })) as HTMLSelectElement;
  sel.onchange = () => { saveSort(list, sel.value as SortBy); onChange(sel.value as SortBy); };
  return h('label', { class: 'sortbar' }, h('span', { class: 'klbl' }, 'Sort'), sel);
}
