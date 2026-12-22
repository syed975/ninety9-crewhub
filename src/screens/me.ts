// Me: your info, Link Slack, requests to Zuhayr (gear, time off, pay questions...), edit setup, sign out.
// Since 0032 the shell adds My hours / Inbox under the profile and "Everything else" (every
// other page, by hub) before This phone: see everything.ts.
import { h } from '../lib/dom';
import { ask } from '../lib/ask';
import { signOut, type Person } from '../lib/auth';
import { addNeed, myNeeds, myProfile } from '../lib/data';
import { reviews } from '../lib/crew';
import { linkSlack, mySlackId, slackInviteLink } from '../lib/claims';
import { notifyPrefsSection } from './notify-prefs';
import { appearanceSection } from './appearance';
import { field } from './ui';
import { requestStatus } from '../lib/status';
import { megaSection } from './megastep';
import { pushNudge } from './pushnudge';

const KINDS = ['Gear', 'Shoot details', 'Edit help', 'Pay or hours', 'Time off', 'Other'];

export async function meScreen(me: Person, refresh: (msg?: string) => void, editSetup: () => void, openInstall: () => void): Promise<HTMLElement> {
  const [p, needs, revs, slackId, invite, prefs, mega, nudge] = await Promise.all([myProfile(me.id), myNeeds(me.id), me.role === 'crew' ? reviews() : Promise.resolve([]), mySlackId(me.id), slackInviteLink(), notifyPrefsSection(me.id, refresh), megaSection(refresh),
    // F71: no notifications on any device: the one-tap card under the name (pushnudge.ts).
    pushNudge({ me, refresh, openInstall })]);
  const row = (k: string, v: string | null | undefined) => v ? h('div', { class: 'row' }, h('span', { class: 'meta' }, k), h('span', {}, v)) : null;

  // Labels above, plain errors under the field (F14).
  const kind = field('What it\'s about', h('select', {}, ...KINDS.map((k) => h('option', { value: k }, k))) as HTMLSelectElement);
  const body = field('What do you need?', h('textarea', { maxlength: '1000', autocapitalize: 'sentences' }) as HTMLTextAreaElement);
  const send = h('button', { type: 'button', class: 'btn primary', onclick: (async (e: Event) => {
    const text = body.input.value.trim();
    if (!text) { body.error('Write what you need first.'); body.input.focus(); return; }
    body.error(null);
    const b = e.currentTarget as HTMLButtonElement; b.disabled = true;
    const err = await addNeed(me.id, kind.input.value, text);
    if (err) { body.error(err); b.disabled = false; return; }
    refresh('Sent to Zuhayr.');
  }) as EventListener }, 'Send');

  // Link Slack. Usually automatic: same email as CrewHub, or the "Link my Slack" button the
  // Grab button sends. Typing the 6-character code here is the fallback.
  const code = field('Code from Slack', h('input', { type: 'text', maxlength: '6', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', enterkeyhint: 'done' }) as HTMLInputElement, '6 letters and numbers');
  const link = h('button', { type: 'button', class: 'btn', onclick: (async () => {
    const v = code.input.value.trim();
    if (v.length !== 6) { code.error('The code is 6 characters.'); return; }
    code.error(null);
    const err = await linkSlack(v);
    if (err) { code.error(err); return; }
    refresh('Slack linked.');
  }) as EventListener }, 'Link');
  const slackSection = h('div', { class: 'section' }, h('h2', {}, 'Slack'),
    // "Join our Slack" only when Zuhayr has set the invite link in Settings (0013).
    invite && !slackId ? h('a', { class: 'btn', href: invite, target: '_blank', rel: 'noopener' }, 'Join our Slack') : null,
    slackId ? h('p', { class: 'muted' }, 'Your Slack is linked. Grab buttons in Slack work for you.') : null,
    h('p', { class: 'muted' }, slackId
      ? 'Joined Slack with a different account? Tap Grab on any post in #tickets, then Link my Slack.'
      : 'Tap Grab on any post in #tickets, then Link my Slack. Or enter the code from Slack here.'),
    slackId ? null : h('div', { class: 'form' }, code.el, h('div', {}, link)));

  return h('div', {},
    h('div', { class: 'section' }, h('h2', {}, me.name),
      h('div', { class: 'list' },
        row('Email', me.email), row('Phone', p?.phone), row('What you do', p?.roles?.join(', ')),
        row('Slack', p?.slack_handle), row('Shirt', p?.shirt), row('Emergency contact', p?.ec_name ? `${p.ec_name} · ${p.ec_phone ?? ''}` : null)),
      h('button', { type: 'button', class: 'btn mt10', onclick: editSetup as EventListener }, 'Edit my info')),
    nudge,
    slackSection,
    mega, // MEGA folder share (0043); null for Zuhayr
    // Zuhayr doesn't ask himself.
    me.role === 'owner' ? null : h('div', { class: 'section', id: 'sec-ask' }, h('h2', {}, 'Ask Zuhayr'), h('div', { class: 'form' }, kind.el, body.el, h('div', {}, send))),
    needs.length && me.role !== 'owner' ? h('div', { class: 'section', id: 'sec-requests' }, h('h3', {}, 'Your requests'),
      h('div', { class: 'list' }, ...needs.map((n) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, n.kind), ' ', n.body, n.reply ? h('div', { class: 'meta' }, 'Reply: ' + n.reply) : null), h('span', { class: n.status === 'open' ? 'chip wn' : 'chip ok' }, requestStatus(n.status)))))) : null,
    // Reviews Zuhayr wrote about your shoots (RLS: only your own).
    revs.length ? h('div', { class: 'section' }, h('h3', {}, 'Reviews'),
      h('div', { class: 'list' }, ...revs.map((r) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, r.shoots?.title ?? 'Shoot'), r.note ? h('div', { class: 'meta' }, r.note) : null),
        h('span', { class: 'chip on' }, `${r.stars ?? '–'} / 5`))))) : null,
    h('div', { id: 'sec-alerts' }, prefs),
    h('div', { id: 'sec-appearance' }, appearanceSection(me.id, me.role === 'owner')),
    h('div', { class: 'section', id: 'sec-phone' }, h('h2', {}, 'This phone'),
      h('button', { type: 'button', class: 'btn', onclick: openInstall as EventListener }, 'Install and notifications')),
    h('button', { type: 'button', class: 'btn', onclick: (async () => { if (await ask('Sign out of Slate?', 'Sign out', 'You sign back in with your email link or Google.')) void signOut(); }) as EventListener }, 'Sign out'),
  );
}
