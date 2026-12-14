// Inbox: your notifications (0021), newest first, in Today / Earlier. Tapping one marks it
// read and opens the exact thing it's about (lib/notelink.ts). The bell in the top bar shows the unread count and
// opens this tab. Rows come from the server (database triggers); RLS shows only your own.
import { h } from '../lib/dom';
import { emptyState } from './ui';
import { undoable } from '../lib/undo';
import { markAllRead, markRead, notes, type Note } from '../lib/notify';
import { openLink } from '../lib/deeplink';
import type { Ctx } from '../modules/types';
import '../styles/inbox.css';
import { at, clock, todayCentral } from '../lib/when';

const time = (iso: string) => clock(iso);
const dayTime = (iso: string) => at(iso, true);
const isToday = (iso: string) => todayCentral(Date.parse(iso)) === todayCentral();

export async function inboxScreen(ctx: Ctx): Promise<HTMLElement> {
  const list = await notes();
  if (list === null) {
    return h('div', { class: 'section' },
      h('p', { class: 'empty' }, 'Your inbox didn\'t load.'),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
  }
  if (!list.length) {
    return h('div', { class: 'section' }, emptyState('Nothing yet. Replies, approved hours, jobs you take and team posts show up here.',
      ['Choose your alerts', () => ctx.go('me', 'alerts')]));
  }

  const open = async (n: Note) => {
    if (!n.read_at) await markRead([n.id]);
    // The exact shoot, ticket, edit, lead or reminder when the link names one (0051).
    if (!openLink(ctx, n.link, 'inbox')) ctx.refresh();
  };
  const item = (n: Note, today: boolean) => h('button', {
    type: 'button', class: 'note' + (n.read_at ? '' : ' unread'), onclick: (() => { void open(n); }) as EventListener,
  },
  h('span', { class: 'note-dot', 'aria-hidden': 'true' }),
  h('span', { class: 'note-main' },
    h('span', { class: 'note-title' }, n.title, n.read_at ? null : h('span', { class: 'sr' }, ' (unread)')),
    n.body ? h('span', { class: 'note-body' }, n.body) : null),
  h('span', { class: 'note-time' }, today ? time(n.created_at) : dayTime(n.created_at)));

  const today = list.filter((n) => isToday(n.created_at));
  const earlier = list.filter((n) => !isToday(n.created_at));
  const unread = list.filter((n) => !n.read_at).length;
  return h('div', { class: 'inbox' },
    h('div', { class: 'row-line inbox-head' },
      h('span', { class: 'meta muted' }, unread ? `${unread} unread` : 'All read'),
      unread ? h('button', { type: 'button', class: 'btn small', onclick: ((e: Event) => {
        // Read at once, with Undo; sent when the Undo window closes (undo.ts).
        const b = e.currentTarget as HTMLButtonElement;
        const rows = [...document.querySelectorAll<HTMLElement>('.inbox .note.unread')];
        undoable('All marked read.', {
          apply: () => { rows.forEach((r) => r.classList.remove('unread')); b.hidden = true; },
          revert: () => { rows.forEach((r) => r.classList.add('unread')); b.hidden = false; },
          commit: () => markAllRead(),
          after: (err) => { if (!err) ctx.refresh(); },
        });
      }) as EventListener }, 'Mark all read') : null),
    today.length ? h('div', { class: 'section' }, h('h3', {}, 'Today'), h('div', { class: 'notes' }, ...today.map((n) => item(n, true)))) : null,
    earlier.length ? h('div', { class: 'section' }, h('h3', {}, 'Earlier'), h('div', { class: 'notes' }, ...earlier.map((n) => item(n, false)))) : null);
}
