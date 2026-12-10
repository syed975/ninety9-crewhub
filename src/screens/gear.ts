// Gear: who has what. Everyone reads it (gear_board in 0006); only the owner edits.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { listPeople } from '../lib/admin';
import { addGear, removeGear, updateGear } from '../lib/crew';

interface GearLine { id: string; name: string; holder_id: string | null; holder: string | null; note: string | null }

export async function gearSection(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const owner = me.role === 'owner';
  const [{ data }, people] = await Promise.all([
    supabase.rpc('gear_board'),
    owner ? listPeople() : Promise.resolve([]),
  ]);
  const gear = (data as GearLine[]) ?? [];
  const act = async (fn: () => Promise<string | null>, ok: string) => { const err = await fn(); refresh(err ?? ok); };

  const line = (g: GearLine) => {
    if (!owner) return h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, g.name), g.note ? h('div', { class: 'meta' }, g.note) : null),
      h('span', { class: g.holder_id === me.id ? 'chip on' : 'meta' }, g.holder_id === me.id ? 'You' : g.holder ?? 'In the studio'));
    const who = h('select', { 'aria-label': 'Who has ' + g.name, class: 'small' },
      h('option', { value: '' }, 'In the studio'),
      ...people.filter((p) => p.active).map((p) => {
        const o = h('option', { value: p.id }, p.name) as HTMLOptionElement; o.selected = p.id === g.holder_id; return o;
      })) as HTMLSelectElement;
    who.onchange = () => act(() => updateGear(g.id, { holder_id: who.value || null }), `${g.name} moved.`);
    return h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, g.name)), who,
      h('button', { type: 'button', class: 'btn small', onclick: (() => { if (confirm(`Remove ${g.name} from the list?`)) void act(() => removeGear(g.id), 'Removed.'); }) as EventListener }, 'Remove'));
  };

  const add = owner ? (() => {
    const input = h('input', { placeholder: 'Add gear', 'aria-label': 'Add gear' }) as HTMLInputElement;
    return h('div', { class: 'actions mt8' }, input, h('button', { type: 'button', class: 'btn small', onclick: (() => {
      if (input.value.trim()) void act(() => addGear(input.value), 'Added.');
    }) as EventListener }, 'Add'));
  })() : null;

  return h('div', { class: 'section' }, h('h3', {}, 'Gear'),
    gear.length ? h('div', { class: 'list' }, ...gear.map(line)) : h('p', { class: 'empty' }, 'No gear listed.'), add);
}
