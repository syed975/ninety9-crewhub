// First-run guide: add CrewHub to the Home Screen, then turn on notifications.
// Shown once after the first sign-in on a device (remembered in localStorage), and
// reachable any time from Me → "Install and notifications".
import { h, brandMark } from '../lib/dom';
import type { Person } from '../lib/auth';
import { canPromptInstall, installed, onInstallChange, platform, promptInstall, pushState, turnOnPush } from '../lib/push';

const SEEN = 'crewhub-install-seen';

export function installGuideSeen(): boolean {
  try { return localStorage.getItem(SEEN) === '1' || installed(); } catch { return true; }
}

function markSeen(): void {
  try { localStorage.setItem(SEEN, '1'); } catch { /* private mode */ }
}

const STEPS: Record<ReturnType<typeof platform>, string[]> = {
  ios: [
    'Open crewhub.ninety9studios.com in Safari.',
    'Tap the Share button (the square with the arrow) at the bottom.',
    'Scroll down and tap Add to Home Screen, then Add.',
    'Open Slate from your Home Screen and sign in once more.',
  ],
  android: [
    'Open crewhub.ninety9studios.com in Chrome.',
    'Tap the three dots at the top right.',
    'Tap Add to Home screen (or Install app), then Install.',
    'Open Slate from your Home Screen.',
  ],
  desktop: [
    'In Chrome or Edge, click the install icon at the right end of the address bar.',
    'Click Install. Slate opens in its own window.',
  ],
};

export function installScreen(me: Person, done: () => void): HTMLElement {
  const p = platform();
  const msg = h('p', { class: 'msg', role: 'status' });
  const state = pushState();

  const pushBtn = h('button', {
    type: 'button', class: 'btn primary',
    onclick: (async () => {
      msg.className = 'msg';
      msg.textContent = 'Asking your phone...';
      const err = await turnOnPush(me.id);
      msg.className = err ? 'msg err' : 'msg';
      msg.textContent = err ?? "Notifications are on. You'll hear about new tickets and shoot changes.";
    }) as EventListener,
  }, state === 'on' ? 'Notifications are on' : 'Turn on notifications');
  if (state === 'on') pushBtn.setAttribute('disabled', '');

  const iosNote = p === 'ios' && !installed()
    ? h('p', { class: 'muted' }, 'On iPhone, notifications only work after Slate is on your Home Screen (iOS 16.4 or newer).')
    : null;

  // Android / desktop Chrome: one tap instead of the menu steps (the steps stay as a fallback).
  const installBtn = h('button', {
    type: 'button', class: 'btn primary',
    onclick: (async () => {
      const ok = await promptInstall();
      msg.className = 'msg';
      msg.textContent = ok ? 'Slate is on your Home Screen. Open it from there.' : '';
    }) as EventListener,
  }, 'Install Slate');
  const syncInstall = () => { installBtn.hidden = installed() || !canPromptInstall(); };
  syncInstall();
  onInstallChange(syncInstall);

  return h('section', { class: 'card install' },
    h('div', { class: 'brand' }, brandMark(), h('span', {}, 'Slate')),
    h('h1', {}, installed() ? 'Turn on notifications' : 'Put Slate on your Home Screen'),
    installBtn,
    installed() ? null : h('ol', { class: 'steps' }, ...STEPS[p].map((s) => h('li', {}, s))),
    iosNote,
    // iPhone in Safari: push can't work until Slate is on the Home Screen, so no button yet (F24).
    state === 'unsupported' || (p === 'ios' && !installed()) ? null : pushBtn,
    msg,
    h('button', { type: 'button', class: 'btn install-done', onclick: (() => { markSeen(); done(); }) as EventListener }, 'Done'),
  );
}
