// Availability: tap hours 8 AM–10 PM for the next 14 days. Tap cycles blank → free → busy.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { myAvailability, saveAvailability, today } from '../lib/data';
import { dayLong } from '../lib/when';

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
    h('tr', {}, h('th', { class: 'tl' }), ...HOURS.map((x) => h('th', { scope: 'col' }, label(x)))),
    ...days.map((day) => {
      const slots = { ...(saved[day] ?? {}) };
      return h('tr', {},
        h('th', { class: 'tl', scope: 'row' }, dayLong(day)),
        ...HOURS.map((x) => {
          const k = String(x);
          const name = `${dayLong(day)} ${label(x)}`;
          const b = h('button', { type: 'button', class: slots[k] ?? '', 'aria-label': `${name}: ${slots[k] || 'not set'}` }) as HTMLButtonElement;
          b.onclick = () => {
            slots[k] = NEXT[slots[k] ?? ''];
            if (!slots[k]) delete slots[k];
            b.className = slots[k] ?? '';
            b.setAttribute('aria-label', `${name}: ${slots[k] || 'not set'}`);
            draft[day] = { ...slots };
            save.disabled = false;
            save.textContent = 'Save changes';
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
    h('p', { class: 'muted' }, 'Tap once for free, twice for busy, again to clear. Times are Central. Swipe the grid for later hours.'),
    h('p', { class: 'av-key', 'aria-hidden': 'true' }, h('span', { class: 'av-sw free' }), 'Free', h('span', { class: 'av-sw busy' }), 'Busy', h('span', { class: 'av-sw' }), 'Not set'),
    h('div', { class: 'avail section' }, table),
    h('div', { class: 'av-save' }, save),
  );
}
