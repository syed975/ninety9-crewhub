// F68: first-run hints for crew and editors. One plain line at the top of each hub the first
// time they open it, with a Got it that hides it for good. No tours. Kept per person on this
// phone (localStorage, keyed by person id), so a shared phone keeps each person's own.
import '../styles/hints.css';
import { h } from './dom';
import type { NavRole } from '../modules/types';

const HINTS: Record<string, string> = {
  home: 'Your day: the next shoot with its call time and address first, then jobs you can grab.',
  schedule: 'Your shoots and the team calendar. Tap a shoot for the call sheet and brief.',
  jobs: 'Your shoots are on top, open jobs to grab under them. To edit has your edit tickets.',
  edits: 'Your edits and their due dates. Send a cut for review when it is ready.',
  me: 'Your info, hours and requests to Zuhayr. Everything else is listed at the bottom.',
  hours: 'Log hours after each shoot or edit. Zuhayr approves them before pay.',
  avail: 'Mark the days you can work so you get offered shoots.',
  gear: 'Check gear out before a shoot and back in after.',
  deliv: 'What each client is getting and when it is due.',
  resources: 'Guides, brand files and links the team uses.',
  team: 'Everyone on the team. Tap a name to see what they do.',
  inbox: 'Every alert you got, newest first.',
};

const key = (person: string) => 'crewhub-hints:' + person;
function seen(person: string): string[] {
  try { return JSON.parse(localStorage.getItem(key(person)) || '[]') as string[]; } catch { return []; }
}
function markSeen(person: string, tab: string): void {
  try { localStorage.setItem(key(person), JSON.stringify([...new Set([...seen(person), tab])])); } catch { /* private mode */ }
}

/** Put the hint for this tab on top of the screen, if this person hasn't dismissed it. */
export function addHint(screen: HTMLElement, tab: string, role: NavRole, person: string): void {
  if (role !== 'crew' && role !== 'editor') return;
  const text = HINTS[tab];
  if (!text || seen(person).includes(tab)) return;
  const line: HTMLElement = h('div', { class: 'hint', role: 'note' },
    h('p', {}, text),
    h('button', { type: 'button', class: 'btn small', onclick: (() => { markSeen(person, tab); line.remove(); }) as EventListener }, 'Got it'));
  screen.prepend(line);
}
