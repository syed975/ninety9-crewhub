// /link-slack?code=XXXXXX — opened from the "Link my Slack" button in Slack (0013).
// Signed in and linked: one button links this Slack account to you (link_slack, 0012).
// main.ts keeps the code through sign-in and sends people here once they're linked.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { clearSlackCode, linkSlack } from '../lib/claims';

/** done() leaves this page and opens the app. */
export function linkSlackScreen(me: Person, code: string, done: () => void): HTMLElement {
  const msg = h('p', { class: 'msg err', role: 'alert' });
  const head = h('div', { class: 'brand' }, h('span', { class: 'mark' }, '99'), h('span', {}, 'CrewHub'));
  const close = () => { clearSlackCode(); history.replaceState(null, '', '/'); done(); };
  const card = h('section', { class: 'card login' });

  const yes = h('button', { type: 'button', class: 'btn primary', onclick: (async (ev: Event) => {
    (ev.currentTarget as HTMLButtonElement).disabled = true;
    const err = await linkSlack(code);
    if (err) { msg.textContent = err; clearSlackCode(); return; }
    clearSlackCode();
    card.replaceChildren(head, h('h1', {}, 'Done'),
      h('p', { class: 'muted' }, 'Go back to Slack and tap Grab again.'),
      h('div', { class: 'stack' }, h('button', { type: 'button', class: 'btn', onclick: close as EventListener }, 'Open CrewHub')));
  }) as EventListener }, 'Link');

  card.append(head,
    h('h1', {}, `Link this Slack account to ${me.name}?`),
    h('p', { class: 'muted' }, 'The Grab buttons in Slack will then work for you.'),
    msg,
    h('div', { class: 'stack' }, yes, h('button', { type: 'button', class: 'btn', onclick: close as EventListener }, 'Not now')));
  return card;
}
