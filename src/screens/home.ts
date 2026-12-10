import { h } from '../lib/dom';
import { signOut, type Person } from '../lib/auth';

const ROLE_LABEL: Record<Person['role'], string> = { owner: 'Owner', partner: 'Partner', crew: 'Crew' };

// Signed-in shell. M2 replaces the placeholder with the real tabs
// (Hub, Shoots, Availability, Edits, Hours, Me).
export function homeScreen(me: Person): HTMLElement {
  return h('section', { class: 'shell' },
    h('header', { class: 'top' },
      h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'CrewHub')),
      h('button', { type: 'button', class: 'btn small', onclick: (() => { void signOut(); }) as EventListener }, 'Sign out'),
    ),
    h('div', { class: 'card' },
      h('h1', {}, `Hi ${me.name.split(' ')[0]}`),
      h('p', { class: 'muted' }, `Signed in as ${ROLE_LABEL[me.role]}${me.email ? ' · ' + me.email : ''}`),
      h('p', {}, 'Your shoots, tickets and hours move here next.'),
    ),
  );
}

export function notInvitedScreen(email: string | undefined): HTMLElement {
  return h('section', { class: 'card login' },
    h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'Ninety9 Studios')),
    h('h1', {}, "You're not on the crew list yet"),
    h('p', { class: 'muted' }, `${email ?? 'This account'} isn't invited or was turned off. Ask Zuhayr to add you, then sign in again.`),
    h('button', { type: 'button', class: 'btn', onclick: (() => { void signOut(); }) as EventListener }, 'Sign out'),
  );
}

export function setupMissingScreen(): HTMLElement {
  return h('section', { class: 'card login' },
    h('h1', {}, 'CrewHub isn’t connected yet'),
    h('p', { class: 'muted' }, 'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are not set for this build.'),
  );
}
