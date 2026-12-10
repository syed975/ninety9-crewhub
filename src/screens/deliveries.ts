// Deliveries: every edit with its MEGA link and the folder it belongs in.
// Crew see their own (and can paste the link); owner and partner see everyone's.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { deliveries, megaPath, type Delivery } from '../lib/crew';
import { updateEdit } from '../lib/data';

export async function deliveriesScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const all = await deliveries();
  const linked = all.filter((d) => d.mega_link);
  const missing = all.filter((d) => !d.mega_link);

  const card = (d: Delivery) => {
    const mine = d.person_id === me.id;
    const input = mine || me.role === 'owner'
      ? h('input', { type: 'url', placeholder: 'Paste MEGA link', value: d.mega_link ?? '', 'aria-label': 'MEGA link for ' + d.project }) as HTMLInputElement
      : null;
    if (input) input.onchange = async () => { const err = await updateEdit(d.id, { mega_link: input.value.trim() || null }); refresh(err ?? 'Link saved.'); };
    return h('div', { class: 'job' },
      h('div', { class: 'row-line' }, h('b', {}, d.project), h('span', { class: 'chip' }, d.status)),
      h('div', { class: 'meta muted' }, [d.client_name, me.role === 'crew' ? null : d.people?.name].filter(Boolean).join(' · ')),
      h('div', { class: 'meta muted mono' }, megaPath(d)),
      d.mega_link ? h('a', { href: d.mega_link, target: '_blank', rel: 'noopener', class: 'btn small mt8' }, 'Open in MEGA') : null,
      input ? h('div', { class: 'mt8' }, input) : null,
    );
  };

  return h('div', {},
    h('h2', {}, 'Deliveries'),
    h('p', { class: 'muted' }, 'Upload to MEGA under Clients / Client / Project / Type, then paste the folder link here.'),
    h('div', { class: 'section' }, h('h3', {}, 'No link yet'),
      missing.length ? h('div', { class: 'list' }, ...missing.map(card)) : h('p', { class: 'empty' }, 'All edits have links.')),
    h('div', { class: 'section' }, h('h3', {}, 'Linked'),
      linked.length ? h('div', { class: 'list' }, ...linked.map(card)) : h('p', { class: 'empty' }, 'Nothing linked yet.')),
  );
}
