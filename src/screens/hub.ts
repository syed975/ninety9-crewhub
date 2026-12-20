// Team HUB: everyone's home tab. Shoot offers waiting on you (0020) first, then posts from Zuhayr (pinned first), open tickets to grab,
// confirmed shoots for the next 14 days, who has what, the team, and the Links /
// How a shoot runs / Ground rules text that Zuhayr and Huzaifa edit.
// No prices or rates anywhere: team_schedule() and team_list() (0009) don't return any,
// and private clients come back as the job type only.
import { dot, h } from '../lib/dom';
import { ask } from '../lib/ask';
import { undoable } from '../lib/undo';
import { listTickets, postBoard, teamBoard } from '../lib/data';
import { hubBlocks, pinPost, posts, removePost, saveHubBlock, teamList, teamSchedule, type HubBlock, type TeamMember } from '../lib/hub';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { longDay, myOffers, partName, respondOffer, type MyOffer } from '../lib/shoots';
import { openShoot } from '../lib/shootlink';
import { onboardingCard } from './onboarding';
import { openTicketsView, partLabel, when } from './tickets';
import { boardGotIt, boardReceipts, boardSeen, myBoardReads, type Receipt } from '../lib/notify';
import type { Post } from '../lib/hub';
import '../styles/inbox.css';

export async function hubScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  const lead = me.role !== 'crew';
  const owner = me.role === 'owner';
  const [board, tickets, team, schedule, people, blocks, offers, onboard] = await Promise.all([
    posts(), listTickets(), teamBoard(), teamSchedule(14), teamList(), hubBlocks(), myOffers(), onboardingCard(ctx),
  ]);
  const block = (key: string) => blocks.find((b) => b.key === key);
  const root = h('div', {});
  const toShoot = (id: string) => openShoot(ctx, id, 'hub');
  if (onboard) root.append(onboard); // new crew: Getting started checklist until it's done (0023)

  // Offers from Zuhayr / Huzaifa: Accept grabs it (same path as Grab), Decline frees it.
  if (offers.length) root.append(h('section', { class: 'section offers', id: 'sec-offers' }, h('h2', {}, 'Offered to you'),
    h('div', { class: 'list' }, ...offers.map((o) => offerCard(o, ctx, toShoot)))));

  // From Zuhayr: pinned posts first. Owner pins/removes; owner and partner post (optionally
  // pinned). Everyone but the author gets a "Got it" button; owner and partner see who has
  // seen each post (0021). Showing a post here marks it seen.
  const ids = board.map((p) => p.id);
  const [reads, receipts] = await Promise.all([myBoardReads(me.id), lead ? boardReceipts(ids) : Promise.resolve([])]);
  const firstName = (id: string | null) => people.find((p) => p.id === id)?.name.split(' ')[0] ?? 'Zuhayr';
  const boardEl = h('div', { class: 'section', id: 'sec-board' }, h('h2', {}, 'From Zuhayr'));
  if (board.length) {
    boardEl.append(h('div', { class: 'list' }, ...board.map((p) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, p.pinned ? h('span', { class: 'pin' }, 'Pinned') : null, p.body,
        h('div', { class: 'meta' }, `${firstName(p.author_id)} · ${shortDate(p.created_at)}`),
        postFoot(p, me.id, reads, receipts.find((r) => r.board_id === p.id), refresh)),
      owner ? h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn small', onclick: (async () => refresh((await pinPost(p.id, !p.pinned)) ?? (p.pinned ? 'Unpinned.' : 'Pinned.'))) as EventListener }, p.pinned ? 'Unpin' : 'Pin'),
        h('button', { type: 'button', class: 'btn small', onclick: (async () => { if (await ask('Remove this post?', 'Remove', 'Crew stop seeing it on Home.')) refresh((await removePost(p.id)) ?? 'Removed.'); }) as EventListener }, 'Remove'),
      ) : null))));
    // Mark what's on screen as seen (only posts I haven't seen yet, so no needless writes).
    const unseen = ids.filter((id) => !reads.some((r) => r.board_id === id));
    void boardSeen(unseen);
  } else boardEl.append(h('p', { class: 'empty' }, 'Nothing posted. Write one below and the crew sees it on Home.'));
  if (lead) {
    const ta = h('textarea', { placeholder: 'Post to the crew', 'aria-label': 'Post to the crew' }) as HTMLTextAreaElement;
    const pin = h('input', { type: 'checkbox' }) as HTMLInputElement;
    boardEl.append(h('div', { class: 'stack mt10' }, ta,
      h('label', { class: 'pin-check' }, pin, 'Pin it to the top'),
      h('button', { type: 'button', class: 'btn small', onclick: (async () => {
        if (!ta.value.trim()) return;
        refresh((await postBoard(me.id, ta.value.trim(), pin.checked)) ?? 'Posted. Everyone gets a notification.');
      }) as EventListener }, 'Post')));
  }
  root.append(boardEl);

  // Open tickets (grab here, same as before).
  root.append(h('div', { class: 'section', id: 'sec-jobs' }, h('h2', {}, 'Open tickets'), openTicketsView(tickets, (m) => refresh(m), toShoot, true)));

  // Confirmed shoots, next 14 days.
  root.append(h('div', { class: 'section' }, h('h2', {}, 'Confirmed shoots, next 14 days'),
    schedule.length ? h('div', { class: 'list' }, ...schedule.map((s) => h('button', { type: 'button', class: 'row tap', onclick: (() => toShoot(s.shoot_id)) as EventListener },
      h('span', { class: 'grow' }, h('b', {}, s.title),
        h('span', { class: 'meta block' }, [when({ day: s.day, due: null, start_time: s.start_time, end_time: s.end_time }), s.place, s.client].filter(Boolean).join(' · '))),
      h('span', { class: s.crew ? 'chip on' : 'chip' }, s.crew ?? 'Needs crew'))))
      : h('p', { class: 'empty' }, 'No confirmed shoots in the next two weeks.')));

  // Who has what (first names only, no money).
  root.append(h('div', { class: 'section' }, h('h2', {}, 'Who has what'),
    team.length ? h('div', { class: 'list' }, ...team.map((t) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, t.title), h('div', { class: 'meta' }, `${t.client ?? 'No client'} · ${partLabel(t as never)} · ${when(t as never)}`)),
      h('span', { class: 'chip on' }, t.person ?? '—'))))
      : h('p', { class: 'empty' }, 'No one has work in the next two weeks.')));

  // The team. Everyone can open a teammate's card; Zuhayr and Huzaifa get the full page
  // (partner: not Zuhayr's). person.ts decides which.
  const canOpen = (_p: TeamMember) => true;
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

// Under a post: "Got it" for everyone but the author; "Seen by 4 of 7" with names for leads.
function postFoot(p: Post, meId: string, reads: { board_id: string; got_it_at: string | null }[], r: Receipt | undefined, refresh: (m?: string) => void): HTMLElement | null {
  const got = Boolean(reads.find((x) => x.board_id === p.id)?.got_it_at);
  const button = p.author_id === meId ? null : h('button', {
    type: 'button', class: 'btn small got-it', 'aria-pressed': got ? 'true' : 'false', disabled: got,
    // Pressed at once, with Undo; sent when the Undo window closes (undo.ts).
    onclick: ((e: Event) => {
      const b = e.currentTarget as HTMLButtonElement;
      undoable('Got it.', {
        apply: () => { b.disabled = true; b.setAttribute('aria-pressed', 'true'); },
        revert: () => { b.disabled = false; b.setAttribute('aria-pressed', 'false'); },
        commit: () => boardGotIt(p.id),
        after: (err) => { if (!err) refresh(); },
      });
    }) as EventListener,
  }, 'Got it');
  const list = (label: string, names: string[]) => names.length ? h('p', {}, `${label}: ${names.join(', ')}`) : null;
  const receipt = r ? h('details', { class: 'receipt' },
    h('summary', {}, `Seen by ${r.seen} of ${r.total}${r.got_it_by.length ? ` · ${r.got_it_by.length} got it` : ''}`),
    list('Got it', r.got_it_by), list('Seen', r.seen_by), list('Not seen yet', r.not_seen)) : null;
  return button || receipt ? h('div', { class: 'post-foot' }, button, receipt) : null;
}

function offerCard(o: MyOffer, ctx: Ctx, toShoot: (id: string) => void): HTMLElement {
  const answer = (accept: boolean) => async (e: Event) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    const [err, r] = await respondOffer(o.offer_id, accept);
    ctx.refresh(err ?? (r === 'accepted' ? `It's yours: ${o.title}` : r === 'declined' ? 'Declined.' : 'This offer has run out.'));
  };
  return h('div', { class: 'job' },
    o.shoot_id ? h('button', { type: 'button', class: 'title-btn', onclick: (() => toShoot(o.shoot_id!)) as EventListener }, o.title) : h('b', {}, o.title),
    h('div', { class: 'meta muted' }, [partName(o.part, o.kind), o.day ? longDay(o.day) : null, o.start_time, o.place].filter(Boolean).join(' · ')),
    h('div', { class: 'meta muted' }, `From ${o.offered_by ?? 'Zuhayr'}`),
    h('div', { class: 'actions mt8' },
      h('button', { type: 'button', class: 'btn primary', onclick: answer(true) as EventListener }, 'Accept'),
      h('button', { type: 'button', class: 'btn', onclick: answer(false) as EventListener }, 'Decline')));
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
