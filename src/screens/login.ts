import { h } from '../lib/dom';
import { sendEmailLink, signInWithGoogle } from '../lib/auth';

/** slackCode: they came from "Link my Slack"; say so, the link happens after sign-in. */
export function loginScreen(slackCode = false): HTMLElement {
  const msg = h('p', { class: 'msg', role: 'status' });
  const email = h('input', {
    type: 'email', id: 'email', name: 'email', autocomplete: 'email', required: true,
    placeholder: 'you@example.com', inputmode: 'email',
  }) as HTMLInputElement;
  const sendBtn = h('button', { type: 'submit', class: 'btn primary' }, 'Email me a link') as HTMLButtonElement;

  const form = h('form', {
    class: 'stack',
    onsubmit: (async (ev: Event) => {
      ev.preventDefault();
      const value = email.value.trim().toLowerCase();
      if (!value) return;
      sendBtn.disabled = true;
      msg.className = 'msg';
      msg.textContent = 'Sending…';
      const err = await sendEmailLink(value);
      sendBtn.disabled = false;
      if (err) { msg.className = 'msg err'; msg.textContent = err; }
      else { msg.textContent = `Check ${value} for your sign-in link.`; }
    }) as EventListener,
  }, h('label', { for: 'email' }, 'Email'), email, sendBtn);

  const google = h('button', {
    type: 'button', class: 'btn',
    onclick: (async () => {
      const err = await signInWithGoogle();
      if (err) { msg.className = 'msg err'; msg.textContent = err; }
    }) as EventListener,
  }, 'Continue with Google');

  return h('section', { class: 'card login' },
    h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'Ninety9 Studios')),
    h('h1', {}, 'Sign in to CrewHub'),
    slackCode ? h('p', { class: 'muted' }, 'Sign in to link your Slack.') : null,
    google,
    h('div', { class: 'or' }, h('span', {}, 'or')),
    form,
    msg,
    h('p', { class: 'foot' }, h('a', { href: '/privacy' }, 'Privacy')),
  );
}
