// The MEGA step (0043): the same block in Getting started (onboarding.ts) and on Me (sec-mega).
//   none / removed  make a free MEGA account, enter the email
//   email_given     waiting: Zuhayr is sharing the folder
//   shared          accept it in MEGA → Shared items, then Done here
//   accepted        done; job links open the right folder
// Also megaNote(): the line under a job link when the folder isn't accepted yet (upload.ts).
import { h } from '../lib/dom';
import { giveMegaEmail, megaAccepted, megaMe, MEGA_FM, MEGA_SIGNUP, needsFolder, type MegaMe } from '../lib/megaaccess';
import { field } from './ui';
import '../styles/megastep.css';

type Refresh = (msg?: string) => void;

const STATUS: Record<MegaMe['status'], [string, string]> = {
  none: ['Not set up', 'wn'], removed: ['Not set up', 'wn'], email_given: ['Waiting for Zuhayr', 'in'],
  shared: ['Accept it', 'wn'], accepted: ['Done', 'ok'],
};
export const megaChip = (m: MegaMe) => h('span', { class: `chip ${STATUS[m.status][1]} mega-chip` }, STATUS[m.status][0]);

function emailForm(m: MegaMe, refresh: Refresh, again = false): HTMLElement {
  const f = field('MEGA account email', h('input', { type: 'email', inputmode: 'email', autocomplete: 'email', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done', maxlength: '254', value: m.email ?? '' }) as HTMLInputElement);
  const save = h('button', { type: 'button', class: 'btn primary', onclick: (async (e: Event) => {
    const b = e.currentTarget as HTMLButtonElement;
    f.error(null); b.disabled = true;
    const err = await giveMegaEmail(f.input.value);
    if (err) { f.error(err); b.disabled = false; f.input.focus(); return; }
    refresh('Saved. Zuhayr shares the folder with that email.');
  }) as EventListener }, again ? 'Save email' : 'Save');
  return h('div', { class: 'form mega-form' }, f.el, h('div', {}, save));
}

/** The step's body for my current state. */
export function megaStep(m: MegaMe, refresh: Refresh): HTMLElement {
  const box = h('div', { class: 'mega-step', 'data-mega': m.status });
  switch (m.status) {
    case 'none':
    case 'removed':
      box.append(
        h('p', {}, 'Make a free account at mega.nz. Use any email you check.'),
        h('p', { class: 'muted' }, 'Enter that email here. Zuhayr shares the Ninety9 Crew folder with it, so you can upload to your jobs.'),
        h('a', { class: 'btn', href: MEGA_SIGNUP, target: '_blank', rel: 'noopener noreferrer' }, 'Open mega.nz'),
        megaAppHint(),
        emailForm(m, refresh));
      break;
    case 'email_given': {
      const change = h('button', { type: 'button', class: 'linkbtn', onclick: (() => { change.replaceWith(emailForm(m, refresh, true)); }) as EventListener }, 'Change email');
      box.append(
        h('p', {}, 'Zuhayr is sharing the folder.'),
        h('p', { class: 'muted' }, `With ${m.email ?? 'your email'}. You get a message here and on Slack when it's shared.`),
        change);
      break;
    }
    case 'shared': {
      const done = h('button', { type: 'button', class: 'btn primary', onclick: (async (e: Event) => {
        const b = e.currentTarget as HTMLButtonElement; b.disabled = true;
        const err = await megaAccepted();
        if (err) { b.disabled = false; msg.textContent = err; msg.hidden = false; return; }
        refresh('Done. Job links open the right folder now.');
      }) as EventListener }, 'Done');
      const msg = h('p', { class: 'field-err', role: 'alert', hidden: true });
      box.append(
        h('p', {}, 'Accept the folder'),
        // MEGA shows a share to someone who isn't a contact yet as Pending: accepting Zuhayr's
        // contact request is what makes the folder appear under Shared items → Incoming.
        h('ol', { class: 'mega-steps' },
          h('li', {}, 'Open MEGA and sign in with ' + (m.email ?? 'your MEGA email') + '.'),
          h('li', {}, 'Accept the contact request from Zuhayr (the bell at the top, or Contacts → Requests).'),
          h('li', {}, 'Go to Shared items → Incoming. Ninety9 Crew is there.'),
          h('li', {}, 'Tap Done here.')),
        h('div', { class: 'actions' }, h('a', { class: 'btn', href: MEGA_FM, target: '_blank', rel: 'noopener noreferrer' }, 'Open MEGA'), done),
        megaAppHint(),
        msg);
      break;
    }
    case 'accepted':
      box.append(h('p', { class: 'muted' }, `Ninety9 Crew is in your MEGA${m.email ? ' (' + m.email + ')' : ''}. Job links open the right folder.`));
      break;
  }
  // One link to the whole folder (0049), once it's shared with me and the sorter saved its handle.
  if (m.top_url && (m.status === 'shared' || m.status === 'accepted')) {
    box.append(h('a', { class: 'btn mega-top', href: m.top_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open Ninety9 Crew in MEGA'), megaAppHint());
  }
  return box;
}

/** Me: the MEGA row. null for Zuhayr, or when it couldn't load. */
export async function megaSection(refresh: Refresh): Promise<HTMLElement | null> {
  const m = await megaMe();
  if (!m?.applies) return null;
  return h('div', { class: 'section', id: 'sec-mega' },
    h('div', { class: 'mega-head' }, h('h2', {}, 'MEGA'), megaChip(m)),
    megaStep(m, refresh));
}

/** One MEGA link with the note under it (tasks, Home upload row, deliveries). null stays null. */
export function withMegaNote(link: HTMLElement | null): HTMLElement | null {
  return link ? h('span', { class: 'up-links' }, link, megaNote(), megaAppHint()) : null;
}

/** Under MEGA links, phones only (CSS): what tapping one does. */
export function megaAppHint(): HTMLElement {
  return h('p', { class: 'meta muted mega-app-hint' }, "Opens in the MEGA app if it's installed; otherwise sign in on the page.");
}

/** Under a job link: "You need the Ninety9 Crew folder in MEGA first", with a way there.
 *  Filled in once my state loads; stays empty for Zuhayr and once accepted. */
export function megaNote(): HTMLElement {
  const note = h('div', { class: 'mega-need', hidden: true });
  void megaMe().then((m) => {
    if (!needsFolder(m)) return;
    // #/me/mega: Me, scrolled to the MEGA row (hash links work while the app is open, F24).
    note.append(h('p', { class: 'meta' }, 'You need the Ninety9 Crew folder in MEGA first.'),
      h('a', { href: '#/me/mega', class: 'btn small' }, m!.status === 'shared' ? 'Accept it' : 'Set it up'));
    note.hidden = false;
  });
  return note;
}
