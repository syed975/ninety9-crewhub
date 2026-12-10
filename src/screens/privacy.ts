import { h } from '../lib/dom';

// /privacy — plain privacy note. Google's sign-in setup requires a public privacy page.
// Keep it factual and short; update it when the app starts storing something new.
export function privacyScreen(): HTMLElement {
  return h('section', { class: 'card login' },
    h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'Ninety9 Studios')),
    h('h1', {}, 'CrewHub privacy'),
    h('p', {}, 'CrewHub is the internal work app for the Ninety9 Studios crew. Only people Ninety9 Studios invites can sign in.'),
    h('p', {}, 'When you sign in with Google or an email link, CrewHub keeps your name, email address and sign-in times. Inside the app it stores the work you do with us: shoots, tickets, availability and hours.'),
    h('p', {}, 'Your data is stored with Supabase and the app is hosted on Netlify. We do not sell it or share it with advertisers. Crew members only see their own page; pay is visible to you and the owner only.'),
    h('p', {}, 'To have your account or data removed, email syed@ninety9studios.com.'),
    h('p', { class: 'muted' }, 'Ninety9 Studios · Frisco, TX'),
    h('a', { href: '/', class: 'btn' }, 'Back to sign in'),
  );
}
