// Team HUB: everyone's home tab. Posts from Zuhayr (pinned first), open tickets to grab,
// confirmed shoots for the next 14 days, who has what, the team, and the Links /
// How a shoot runs / Ground rules text that Zuhayr and Huzaifa edit.
// No prices or rates anywhere: team_schedule() and team_list() (0009) don't return any,
// and private clients come back as the job type only.
import { dot, h } from '../lib/dom';
import { listTickets, postBoard, teamBoard } from '../lib/data';
import { hubBlocks, pinPost, posts, removePost, saveHubBlock, teamList, teamSchedule, type HubBlock, type TeamMember } from '../lib/hub';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { openTicketsView, partLabel, when } from './tickets';

export async function hubScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  const lead = me.role !== 'crew';
  const owner = me.role === 'owner';
  const [board, tickets, team, schedule, people, blocks] = await Promise.all([
    posts(), listTickets(), teamBoard(), teamSchedule(14), teamList(), hubBlocks(),
  ]);
  const block = (key: string) => blocks.find((b) => b.key === key);
  const root = h('div', {});

  // From Zuhayr: pinned posts first. Owner pins/removes; owner and partner post.
  const boardEl = h('div', { class: 'section' }, h('h2', {}, 'From Zuhayr'));
  if (board.length) {
    boardEl.append(h('div', { class: 'list' }, ...board.map((p) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, p.pinned ? h('span', { class: 'pin' }, 'Pinned') : null, p.body,
        h('div', { class: 'meta' }, shortDate(p.created_at))),
      owner ? h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn small', onclick: (async () => refresh((await pinPost(p.id, !p.pinned)) ?? (p.pinned ? 'Unpinned.' : 'Pinned.'))) as EventListener }, p.pinned ? 'Unpin' : 'Pin'),
        h('button', { type: 'button', class: 'btn small', onclick: (async () => { if (confirm('Remove this post?')) refresh((await removePost(p.id)) ?? 'Removed.'); }) as EventListener }, 'Remove'),
      ) : null))));
  } else boardEl.append(h('p', { class: 'empty' }, 'Nothing posted.'));
  if (lead) {
    const ta = h('textarea', { placeholder: 'Post to the crew', 'aria-label': 'Post to the crew' }) as HTMLTextAreaElement;
    boardEl.append(h('div', { class: 'stack mt10' }, ta,
      h('button', { type: 'button', class: 'btn small', onclick: (async () => {
        if (!ta.value.trim()) return;
        refresh((await postBoard(me.id, ta.value.trim())) ?? 'Posted.');
      }) as EventListener }, 'Post')));
  }
  root.append(boardEl);

  // Open tickets (grab here, same as before).
  root.append(h('div', { class: 'section' }, h('h2', {}, 'Open tickets'), openTicketsView(tickets, (m) => refresh(m))));

  // Confirmed shoots, next 14 days.
  root.append(h('div', { class: 'section' }, h('h2', {}, 'Confirmed shoots, next 14 days'),
    schedule.length ? h('div', { class: 'list' }, ...schedule.map((s) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, s.title),
        h('div', { class: 'meta' }, [when({ day: s.day, due: null, start_time: s.start_time, end_time: s.end_time }), s.place, s.client].filter(Boolean).join(' · '))),
      h('span', { class: s.crew ? 'chip on' : 'chip' }, s.crew ?? 'Needs crew'))))
      : h('p', { class: 'empty' }, 'No confirmed shoots in the next two weeks.')));

  // Who has what (first names only, no money).
  root.append(h('div', { class: 'section' }, h('h2', {}, 'Who has what'),
    team.length ? h('div', { class: 'list' }, ...team.map((t) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, t.title), h('div', { class: 'meta' }, `${t.client ?? 'No client'} · ${partLabel(t as never)} · ${when(t as never)}`)),
      h('span', { class: 'chip on' }, t.person ?? '—'))))
      : h('p', { class: 'empty' }, 'No one has work in the next two weeks.')));

  // The team. Owner and partner can open each person's page (partner: not Zuhayr's).
  const canOpen = (p: TeamMember) => owner || (me.role === 'partner' && p.role !== 'owner');
  root.append(h('div', { class: 'section' }, h('h2', {}, 'Team'),
    h('div', { class: 'team' }, ...people.map((p) => h('div', { class: 'member' },
      h('div', { class: 'row-line' }, h('b', {}, dot(p.color), ' ', p.name), h('span', { class: 'meta muted' }, roleName(p.role))),
      p.skills.length ? h('div', { class: 'meta muted' }, p.skills.join(', ')) : null,
      p.id !== me.id && canOpen(p) ? h('button', { type: 'button', class: 'btn small mt8', onclick: (() => ctx.openPerson(p.id)) as EventListener }, 'Open page') : null)))));

  // Links, How a shoot runs, Ground rules.
  for (const key of ['links', 'flow', 'rules']) {
    const b = block(key);
    if (b) root.append(textBlock(b, lead, ctx));
  }
  return root;
}

const roleName = (r: string) => (r === 'owner' ? 'Owner' : r === 'partner' ? 'Partner' : 'Crew');

// One editable text block. Each line is an item. Links lines are "Label | https://... | note".
function textBlock(b: HubBlock, canEdit: boolean, ctx: Ctx): HTMLElement {
  const lines = b.body.split('\n').map((l) => l.trim()).filter(Boolean);
  const view = b.key === 'links'
    ? h('div', { class: 'links' }, ...lines.map((l) => {
      const [label, url, note] = l.split('|').map((x) => x.trim());
      if (!url || !/^https:\/\//i.test(url)) return h('div', { class: 'link' }, h('b', {}, label));
      return h('a', { class: 'link', href: url, target: '_blank', rel: 'noopener' }, h('b', {}, label), note ? h('span', {}, note) : null);
    }))
    : h(b.key === 'flow' ? 'ol' : 'ul', { class: b.key === 'flow' ? 'steps' : 'rules' }, ...lines.map((l) => h('li', {}, l)));

  const sec = h('div', { class: 'section' }, h('h2', {}, b.title), lines.length ? view : h('p', { class: 'empty' }, 'Nothing here yet.'));
  if (!canEdit) return sec;
  const ta = h('textarea', { 'aria-label': 'Edit ' + b.title, class: 'tall' }) as HTMLTextAreaElement;
  ta.value = b.body;
  const editor = h('div', { class: 'stack mt10', hidden: true },
    b.key === 'links' ? h('p', { class: 'meta muted' }, 'One link per line: Label | https://... | short note') : h('p', { class: 'meta muted' }, 'One item per line.'),
    ta,
    h('button', { type: 'button', class: 'btn small', onclick: (async () => ctx.refresh((await saveHubBlock(b.key, ta.value.trim(), ctx.me.id)) ?? `${b.title} saved.`)) as EventListener }, 'Save'));
  sec.append(h('button', { type: 'button', class: 'btn small mt8', onclick: (() => { editor.hidden = !editor.hidden; }) as EventListener }, 'Edit'), editor);
  return sec;
}
