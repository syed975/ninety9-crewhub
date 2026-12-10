import { h } from '../lib/dom';
import { signOut } from '../lib/auth';

export function notInvitedScreen(email: string | undefined): HTMLElement {
  return h('section', { class: 'card login' },
    h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'Ninety9 Studios')),
    h('h1', {}, 'This account is turned off'),
    h('p', { class: 'muted' }, `${email ?? 'This account'} can't open CrewHub right now. Ask Zuhayr.`),
    h('button', { type: 'button', class: 'btn', onclick: (() => { void signOut(); }) as EventListener }, 'Sign out'),
  );
}

export function setupMissingScreen(): HTMLElement {
  return h('section', { class: 'card login' },
    h('h1', {}, 'CrewHub isn’t connected yet'),
    h('p', { class: 'muted' }, 'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are not set for this build.'),
  );
}
