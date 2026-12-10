// Me: your info, requests to Zuhayr (gear, time off, pay questions...), edit setup, sign out.
import { h } from '../lib/dom';
import { signOut, type Person } from '../lib/auth';
import { addNeed, myNeeds, myProfile } from '../lib/data';

const KINDS = ['Gear', 'Shoot details', 'Edit help', 'Pay or hours', 'Time off', 'Other'];

export async function meScreen(me: Person, refresh: (msg?: string) => void, editSetup: () => void, openInstall: () => void): Promise<HTMLElement> {
  const [p, needs] = await Promise.all([myProfile(me.id), myNeeds(me.id)]);
  const row = (k: string, v: string | null | undefined) => v ? h('div', { class: 'row' }, h('span', { class: 'meta' }, k), h('span', {}, v)) : null;

  const kind = h('select', { 'aria-label': 'Type' }, ...KINDS.map((k) => h('option', { value: k }, k))) as HTMLSelectElement;
  const body = h('textarea', { placeholder: 'What do you need?', 'aria-label': 'Request' }) as HTMLTextAreaElement;
  const send = h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
    if (!body.value.trim()) return;
    const err = await addNeed(me.id, kind.value, body.value.trim());
    refresh(err ?? 'Sent to Zuhayr.');
  }) as EventListener }, 'Send');

  return h('div', {},
    h('div', { class: 'section' }, h('h2', {}, me.name),
      h('div', { class: 'list' },
        row('Email', me.email), row('Phone', p?.phone), row('What you do', p?.roles?.join(', ')),
        row('Slack', p?.slack_handle), row('Shirt', p?.shirt), row('Emergency contact', p?.ec_name ? `${p.ec_name} · ${p.ec_phone ?? ''}` : null)),
      h('button', { type: 'button', class: 'btn', style: 'margin-top:10px', onclick: editSetup as EventListener }, 'Edit my info')),
    h('div', { class: 'section' }, h('h2', {}, 'Ask Zuhayr'), h('div', { class: 'stack' }, kind, body, send)),
    needs.length ? h('div', { class: 'section' }, h('h3', {}, 'Your requests'),
      h('div', { class: 'list' }, ...needs.map((n) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, n.kind), ' ', n.body), h('span', { class: n.status === 'done' ? 'chip' : 'chip on' }, n.status === 'done' ? 'Done' : 'Open'))))) : null,
    h('div', { class: 'section' }, h('h2', {}, 'This phone'),
      h('button', { type: 'button', class: 'btn', onclick: openInstall as EventListener }, 'Install and notifications')),
    h('button', { type: 'button', class: 'btn', onclick: (() => { void signOut(); }) as EventListener }, 'Sign out'),
  );
}
