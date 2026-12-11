// Signed in, but not linked to anyone on the crew list yet (0012).
// "Who are you?" → tap your name → "Waiting for Zuhayr to approve" → (approved) setup.
// The list comes from unclaimed_names(): names only, nothing else about anyone.
import { h, brandMark } from '../lib/dom';
import { ask } from '../lib/ask';
import { signOut } from '../lib/auth';
import { cancelClaim, claimName, myClaim, onMyClaim, unclaimedNames } from '../lib/claims';
import { notInvitedScreen } from './home';

let stopLive: (() => void) | null = null;
/** Stop listening for claim changes (called once the login is linked). */
export function stopClaimLive(): void { stopLive?.(); stopLive = null; }

/** who = the email or phone they signed in with. again() re-runs the app's main render. */
export async function claimScreen(who: string | undefined, again: () => void): Promise<HTMLElement> {
  stopLive?.(); stopLive = null;
  const state = await myClaim();
  if (state?.status === 'off') return notInvitedScreen(who);

  const msg = h('p', { class: 'msg err', role: 'alert' });
  const signOutBtn = h('button', { type: 'button', class: 'btn', onclick: (() => { void signOut(); }) as EventListener }, 'Sign out');
  const head = h('div', { class: 'brand' }, brandMark(), h('span', {}, 'Slate · Ninety9 Studios'));
  const signedIn = h('p', { class: 'foot' }, `Signed in as ${who ?? 'this account'}`);
  const retry = h('button', { type: 'button', class: 'btn primary', onclick: (() => again()) as EventListener }, 'Try again');

  // No answer (no signal), or already linked but the app couldn't load it: let them retry.
  if (!state || state.status === 'linked' || state.status === 'approved') {
    return h('section', { class: 'card login' }, head,
      h('h1', {}, state ? 'You\'re approved' : 'Couldn\'t load'),
      h('p', { class: 'muted' }, state ? 'Tap below to open Slate.' : 'Check your signal and try again.'),
      h('div', { class: 'stack' }, retry, signOutBtn), signedIn);
  }

  if (state.status === 'pending') {
    // Redraw the moment Zuhayr decides (Realtime; RLS only sends this login's own claim).
    stopLive = onMyClaim(() => again());
    return h('section', { class: 'card login' }, head,
      h('h1', {}, 'Waiting for Zuhayr to approve'),
      h('p', { class: 'muted' }, `You picked ${state.name}. This page opens the app once he approves.`),
      h('p', { class: 'muted' }, 'You can close this page. Open crewhub.ninety9studios.com again later.'),
      msg,
      h('div', { class: 'stack' },
        h('button', { type: 'button', class: 'btn primary', onclick: (() => again()) as EventListener }, 'Check again'),
        h('button', { type: 'button', class: 'btn', onclick: (async () => {
          const err = await cancelClaim();
          if (err) { msg.textContent = err; return; }
          again();
        }) as EventListener }, 'Wrong name? Cancel'),
        signOutBtn),
      signedIn);
  }

  // none / rejected / cancelled: pick a name (if tries are left).
  if (state.tries_left <= 0) {
    return h('section', { class: 'card login' }, head,
      h('h1', {}, 'Ask Zuhayr to add you'),
      h('p', { class: 'muted' }, 'You\'ve used all your tries picking a name. Text Zuhayr your name and the email below.'),
      h('div', { class: 'stack' }, signOutBtn), signedIn);
  }
  const names = await unclaimedNames();
  const pick = async (id: string, name: string) => {
    if (!(await ask(`Are you ${name}?`, `Yes, I'm ${name.split(' ')[0]}`, 'Zuhayr gets a message and lets you in. A wrong pick uses one of your tries.'))) return;
    const err = await claimName(id);
    if (err) { msg.textContent = err; return; }
    again();
  };
  return h('section', { class: 'card login' }, head,
    h('h1', {}, 'Who are you?'),
    state.status === 'rejected' ? h('p', { class: 'msg err' }, `Zuhayr didn't approve ${state.name ?? 'that name'}. Pick again or text him.`) : null,
    h('p', { class: 'muted' }, 'Tap your name. Zuhayr checks it, then you\'re in.'),
    names.length
      ? h('div', { class: 'names' }, ...names.map((n) =>
          h('button', { type: 'button', class: 'btn', onclick: (() => { void pick(n.id, n.name); }) as EventListener }, n.name)))
      : h('p', { class: 'empty' }, 'No names to pick. Ask Zuhayr to add you.'),
    msg,
    h('p', { class: 'muted' }, `${state.tries_left} ${state.tries_left === 1 ? 'try' : 'tries'} left.`),
    h('div', { class: 'stack' }, signOutBtn), signedIn);
}
