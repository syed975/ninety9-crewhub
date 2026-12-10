// Hub: posts from Zuhayr/Huzaifa, open tickets to grab, and who has what (Team HUB).
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { boardPosts, listTickets, postBoard, teamBoard } from '../lib/data';
import { openTicketsView, partLabel, when } from './tickets';

export async function hubScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const [posts, tickets, team] = await Promise.all([boardPosts(), listTickets(), teamBoard()]);
  const root = h('div', {});

  // Board
  const board = h('div', { class: 'section' }, h('h2', {}, 'From Zuhayr'));
  if (posts.length) {
    board.append(h('div', { class: 'list' }, ...posts.map((p) =>
      h('div', { class: 'row' }, h('div', { class: 'grow' }, p.body,
        h('div', { class: 'meta' }, new Date(p.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })))))));
  } else board.append(h('p', { class: 'empty' }, 'Nothing posted.'));
  if (me.role !== 'crew') {
    const ta = h('textarea', { placeholder: 'Post to the crew', 'aria-label': 'Post to the crew' }) as HTMLTextAreaElement;
    board.append(h('div', { class: 'stack', style: 'margin-top:10px' }, ta,
      h('button', { type: 'button', class: 'btn small', onclick: (async () => {
        if (!ta.value.trim()) return;
        const err = await postBoard(me.id, ta.value.trim());
        refresh(err ?? 'Posted.');
      }) as EventListener }, 'Post')));
  }
  root.append(board);

  // Open tickets
  root.append(h('div', { class: 'section' }, h('h2', {}, 'Open tickets'), openTicketsView(tickets, (m) => refresh(m))));

  // Team: who has what (first names only, no money)
  const teamEl = h('div', { class: 'section' }, h('h2', {}, 'Team'));
  if (team.length) {
    teamEl.append(h('div', { class: 'list' }, ...team.map((t) =>
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, t.title), h('div', { class: 'meta' }, `${t.client ?? 'No client'} · ${partLabel(t as never)} · ${when(t as never)}`)),
        h('span', { class: 'chip on' }, t.person ?? '—')))));
  } else teamEl.append(h('p', { class: 'empty' }, 'No one has work in the next two weeks.'));
  root.append(teamEl);
  return root;
}
