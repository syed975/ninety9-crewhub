// Me: your info, Link Slack, requests to Zuhayr (gear, time off, pay questions...), edit setup, sign out.
import { h } from '../lib/dom';
import { signOut, type Person } from '../lib/auth';
import { addNeed, myNeeds, myProfile } from '../lib/data';
import { reviews } from '../lib/crew';
import { linkSlack, mySlackId } from '../lib/claims';

const KINDS = ['Gear', 'Shoot details', 'Edit help', 'Pay or hours', 'Time off', 'Other'];

export async function meScreen(me: Person, refresh: (msg?: string) => void, editSetup: () => void, openInstall: () => void): Promise<HTMLElement> {
  const [p, needs, revs, slackId] = await Promise.all([myProfile(me.id), myNeeds(me.id), me.role === 'crew' ? reviews() : Promise.resolve([]), mySlackId(me.id)]);
  const row = (k: string, v: string | null | undefined) => v ? h('div', { class: 'row' }, h('span', { class: 'meta' }, k), h('span', {}, v)) : null;

  const kind = h('select', { 'aria-label': 'Type' }, ...KINDS.map((k) => h('option', { value: k }, k))) as HTMLSelectElement;
  const body = h('textarea', { placeholder: 'What do you need?', 'aria-label': 'Request' }) as HTMLTextAreaElement;
  const send = h('button', { type: 'button', class: 'btn primary', onclick: (async () => {
    if (!body.value.trim()) return;
    const err = await addNeed(me.id, kind.value, body.value.trim());
    refresh(err ?? 'Sent to Zuhayr.');
  }) as EventListener }, 'Send');

  // Link Slack: the Grab button in Slack gives a 6-character code to anyone it doesn't know.
  const code = h('input', { class: 'small', placeholder: 'Code from Slack', maxlength: '6', autocomplete: 'off', 'aria-label': 'Code from Slack' }) as HTMLInputElement;
  const link = h('button', { type: 'button', class: 'btn small primary', onclick: (async () => {
    if (!code.value.trim()) return;
    const err = await linkSlack(code.value);
    refresh(err ?? 'Slack linked.');
  }) as EventListener }, 'Link');
  const slackSection = h('div', { class: 'section' }, h('h2', {}, 'Link Slack'),
    slackId ? h('p', { class: 'muted' }, 'Your Slack is linked. Grab buttons in Slack work for you.') : null,
    h('p', { class: 'muted' }, slackId
      ? 'Joined Slack with a different account? Tap Grab on any post in #tickets, then enter the code here.'
      : 'Tap Grab on any post in #tickets. Slack replies with a code. Enter it here.'),
    h('div', { class: 'actions' }, code, link));

  return h('div', {},
    h('div', { class: 'section' }, h('h2', {}, me.name),
      h('div', { class: 'list' },
        row('Email', me.email), row('Phone', p?.phone), row('What you do', p?.roles?.join(', ')),
        row('Slack', p?.slack_handle), row('Shirt', p?.shirt), row('Emergency contact', p?.ec_name ? `${p.ec_name} · ${p.ec_phone ?? ''}` : null)),
      h('button', { type: 'button', class: 'btn mt10', onclick: editSetup as EventListener }, 'Edit my info')),
    slackSection,
    h('div', { class: 'section' }, h('h2', {}, 'Ask Zuhayr'), h('div', { class: 'stack' }, kind, body, send)),
    needs.length ? h('div', { class: 'section' }, h('h3', {}, 'Your requests'),
      h('div', { class: 'list' }, ...needs.map((n) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, n.kind), ' ', n.body, n.reply ? h('div', { class: 'meta' }, 'Reply: ' + n.reply) : null), h('span', { class: n.status === 'done' ? 'chip' : 'chip on' }, n.status === 'done' ? 'Done' : 'Open'))))) : null,
    // Reviews Zuhayr wrote about your shoots (RLS: only your own).
    revs.length ? h('div', { class: 'section' }, h('h3', {}, 'Reviews'),
      h('div', { class: 'list' }, ...revs.map((r) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, r.shoots?.title ?? 'Shoot'), r.note ? h('div', { class: 'meta' }, r.note) : null),
        h('span', { class: 'chip on' }, `${r.stars ?? '–'} / 5`))))) : null,
    h('div', { class: 'section' }, h('h2', {}, 'This phone'),
      h('button', { type: 'button', class: 'btn', onclick: openInstall as EventListener }, 'Install and notifications')),
    h('button', { type: 'button', class: 'btn', onclick: (() => { void signOut(); }) as EventListener }, 'Sign out'),
  );
}
