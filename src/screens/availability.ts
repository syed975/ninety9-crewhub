// Availability: tap hours 8 AM–10 PM for the next 14 days. Tap cycles blank → free → busy.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { myAvailability, saveAvailability, today } from '../lib/data';

const HOURS = Array.from({ length: 15 }, (_, i) => i + 8); // 8..22
const label = (x: number) => (x % 12 || 12) + (x < 12 ? 'a' : 'p');
const NEXT: Record<string, string> = { '': 'free', free: 'busy', busy: '' };

export async function availabilityScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const start = today();
  const saved = await myAvailability(me.id, start);
  const draft: Record<string, Record<string, string>> = {};
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(start + 'T12:00:00'); d.setDate(d.getDate() + i); return d.toISOString().slice(0, 10);
  });

  const table = h('table', {},
    h('tr', {}, h('th', {}), ...HOURS.map((x) => h('th', {}, label(x)))),
    ...days.map((day) => {
      const slots = { ...(saved[day] ?? {}) };
      return h('tr', {},
        h('th', { style: 'text-align:left' }, new Date(day + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' })),
        ...HOURS.map((x) => {
          const k = String(x);
          const b = h('button', { type: 'button', class: slots[k] ?? '', 'aria-label': `${day} ${label(x)} ${slots[k] || 'not set'}` }) as HTMLButtonElement;
          b.onclick = () => {
            slots[k] = NEXT[slots[k] ?? ''];
            if (!slots[k]) delete slots[k];
            b.className = slots[k] ?? '';
            draft[day] = { ...slots };
            save.disabled = false;
          };
          return h('td', {}, b);
        }));
    }));

  const save = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: (async () => {
    const err = await saveAvailability(me.id, draft);
    refresh(err ?? 'Availability saved.');
  }) as EventListener }) as HTMLButtonElement;
  save.textContent = 'Save';

  return h('div', {},
    h('h2', {}, 'Availability'),
    h('p', { class: 'muted' }, 'Tap once for free, twice for busy, again to clear. Times are Central.'),
    h('div', { class: 'avail section' }, table),
    save,
  );
}
