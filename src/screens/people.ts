// People (owner only): who's on the list, add someone, turn them off/on, change role,
// set their Slack member ID, open someone's team page.
// A row with an email links that login automatically. A name-only row is claimed on
// "Who are you?" and approved in Crew hub (0012).
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { invitePerson, listPeople, updatePerson, type PersonRow, type Role } from '../lib/admin';
import { shortDate } from './fmt';

export async function peopleScreen(me: Person, refresh: (msg?: string) => void, openPerson?: (id: string) => void): Promise<HTMLElement> {
  const people = await listPeople();

  // Invite form
  const name = h('input', { placeholder: 'Name', 'aria-label': 'Name' }) as HTMLInputElement;
  const contact = h('input', { placeholder: 'Email or phone (optional)', 'aria-label': 'Email or phone (optional)' }) as HTMLInputElement;
  const role = h('select', { 'aria-label': 'Role' }, h('option', { value: 'crew' }, 'Crew'), h('option', { value: 'partner' }, 'Partner')) as HTMLSelectElement;
  const invite = h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
    if (!name.value.trim()) return refresh('Add a name.');
    const err = await invitePerson(name.value, contact.value, role.value as 'crew' | 'partner');
    refresh(err ?? (contact.value.trim()
      ? `${name.value.trim()} added. They can sign in at crewhub.ninety9studios.com with Google or an email link.`
      : `${name.value.trim()} added. They sign up at crewhub.ninety9studios.com, pick their name, and you approve it in Crew hub.`));
  }) as EventListener }, 'Add');

  const row = (p: PersonRow) => {
    const self = p.id === me.id;
    const roleSel = h('select', { 'aria-label': 'Role for ' + p.name, class: 'small' },
      ...(['crew', 'partner', 'owner'] as Role[]).map((r) => {
        const o = h('option', { value: r }, r[0].toUpperCase() + r.slice(1)) as HTMLOptionElement; o.selected = r === p.role; return o;
      })) as HTMLSelectElement;
    roleSel.disabled = self; // don't lock yourself out
    roleSel.onchange = async () => {
      if (roleSel.value === 'owner' && !confirm(`Make ${p.name} an owner? Owners see all pay.`)) return refresh();
      const err = await updatePerson(p.id, { role: roleSel.value as Role });
      refresh(err ?? `${p.name} is now ${roleSel.value}.`);
    };
    const toggle = self ? null : h('button', { type: 'button', class: 'btn small', onclick: (async () => {
      const err = await updatePerson(p.id, { active: !p.active });
      refresh(err ?? `${p.name} ${p.active ? 'turned off. They can no longer sign in.' : 'turned back on.'}`);
    }) as EventListener }, p.active ? 'Turn off' : 'Turn on');

    // Slack member ID (Slack profile → ⋮ → Copy member ID). Fallback when the code
    // from the Grab button can't be used. Empty + Save clears it.
    const slack = h('input', { class: 'small', placeholder: 'Slack member ID', value: p.slack_id ?? '', 'aria-label': 'Slack member ID for ' + p.name }) as HTMLInputElement;
    const saveSlack = h('button', { type: 'button', class: 'btn small', onclick: (async () => {
      const v = slack.value.trim().toUpperCase();
      if (v && !/^[UW][A-Z0-9]{6,}$/.test(v)) return refresh('A Slack member ID looks like U012ABCDEF.');
      const err = await updatePerson(p.id, { slack_id: v || null });
      refresh(err ?? (v ? `${p.name} linked to Slack.` : `${p.name} unlinked from Slack.`));
    }) as EventListener }, 'Save Slack');

    return h('div', { class: 'job' + (p.active ? '' : ' off') },
      h('div', { class: 'row-line' },
        h('b', {}, p.name),
        h('span', { class: 'actions' },
          h('span', { class: p.slack_id ? 'chip on' : 'chip' }, p.slack_id ? 'Slack linked' : 'Slack not linked'),
          h('span', { class: p.active ? 'chip on' : 'chip' }, p.active ? 'Active' : 'Off'))),
      h('div', { class: 'meta muted' }, [p.email, p.phone].filter(Boolean).join(' · ')),
      h('div', { class: 'meta muted' },
        (p.last_seen_at ? 'Seen ' + shortDate(p.last_seen_at) : p.auth_user_id ? 'Signed in' : p.email || p.phone ? 'Not signed in yet' : 'Not claimed yet') +
        (p.role === 'owner' ? '' : p.setup_done ? ' · Setup done' : ' · Setup not done')),
      h('div', { class: 'actions mt8' }, roleSel, toggle,
        // Their team page, read only (what they see on their own tabs).
        !self && openPerson ? h('button', { type: 'button', class: 'btn small', onclick: (() => openPerson(p.id)) as EventListener }, 'Open page') : null),
      h('div', { class: 'actions mt8' }, slack, saveSlack),
    );
  };

  const active = people.filter((p) => p.active);
  const off = people.filter((p) => !p.active);
  return h('div', {},
    h('div', { class: 'section' }, h('h2', {}, 'Add someone'), h('div', { class: 'stack' }, name, contact, role, invite)),
    h('div', { class: 'section' }, h('h2', {}, `People (${active.length})`), h('div', { class: 'list' }, ...active.map(row))),
    off.length ? h('div', { class: 'section' }, h('h3', {}, 'Turned off'), h('div', { class: 'list' }, ...off.map(row))) : null,
  );
}
