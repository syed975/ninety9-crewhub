// Crew hub: Zuhayr's owner view of the crew. Approvals (name claims to approve; who
// hasn't signed up or finished setup, folded), everyone's pages, the Ask Zuhayr inbox with replies, shoot check-ins, hours and
// pay waiting, feedback, edit queues, board and gear. It links to the People, Pay and
// Shoots tabs for the full screens instead of copying them.
import { h } from '../lib/dom';
import { listTickets, today } from '../lib/data';
import { listPeople, payLines } from '../lib/admin';
import { reviews } from '../lib/crew';
import { decideClaim, pendingClaims } from '../lib/claims';
import { allNeeds, editQueue, pinPost, posts, replyNeed, rsvpsFor, type Need } from '../lib/hub';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import { gearSection } from './gear';
import { onboardingSection } from './onboarding';
import { when } from './tickets';
import { editStatus } from '../lib/status';
import { supabase } from '../lib/supabase';
import '../styles/pushnudge.css';

const RSVP: Record<string, string> = { yes: 'Yes', no: 'No', maybe: 'Maybe', here: "I'm here", wrapped: 'Wrapped' };

export async function crewHubScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  if (me.role !== 'owner') return h('p', { class: 'empty' }, 'Crew hub is Zuhayr\'s page.');
  const from = new Date(Date.now() - 56 * 864e5).toISOString().slice(0, 10);
  const [people, needs, tickets, lines, revs, queue, board, claims, onboard, pushed] = await Promise.all([
    listPeople(), allNeeds(), listTickets(), payLines(from), reviews(), editQueue(), posts(12), pendingClaims(), onboardingSection(ctx), pushPeople(),
  ]);
  const act = async (fn: () => Promise<string | null>, ok: string) => refresh((await fn()) ?? ok);
  const name = (id: string | null) => people.find((p) => p.id === id)?.name ?? 'Unknown';
  const openBtn = (id: string) => h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.openPerson(id)) as EventListener }, 'Open page');
  const active = people.filter((p) => p.active && p.role !== 'owner');

  // F71: who Slate can't reach at all (no notifications on any device and no Slack): reminders, call
  // times and edits never get to them. On top, so it gets fixed. Unknown push (offline) shows nothing.
  const unreachable = pushed ? active.filter((p) => !p.slack_id && !pushed.has(p.id)) : [];
  const noPush = pushed ? active.filter((p) => p.slack_id && !pushed.has(p.id)) : [];
  const reach = unreachable.length || noPush.length ? h('div', { class: 'section unreach', id: 'sec-reach' },
    h('h3', {}, unreachable.length ? `Can't reach (${unreachable.length})` : 'Slack only'),
    unreachable.length ? h('p', { class: 'meta' }, 'No notifications and no Slack. They get no reminders until one is on.') : null,
    // Names as buttons (open their page), wrapped: 13 people stay a few lines, not a long list.
    unreachable.length ? h('div', { class: 'unreach-names' }, ...unreachable.map((p) =>
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.openPerson(p.id)) as EventListener, 'aria-label': `${p.name}: open page` }, p.name))) : null,
    unreachable.length ? h('p', { class: 'meta' }, 'Ask them to open Slate and tap Turn on notifications.') : null,
    noPush.length ? h('p', { class: 'meta' }, `Slack only, no notifications: ${noPush.map((p) => p.name).join(', ')}`) : null) : null;

  // Approvals are pending name claims only. Everyone else who hasn't signed up (no login, no
  // pending claim) or hasn't finished setup goes in folded lists so they don't bury claims.
  const claimed = new Set(claims.map((c) => c.person_id));
  const notSignedUp = active.filter((p) => !p.auth_user_id && !claimed.has(p.id));
  const noSetup = active.filter((p) => p.auth_user_id && !p.setup_done);
  const fold = (title: string, list: typeof active, why: (p: (typeof active)[number]) => string) => list.length
    ? h('details', { class: 'fold mt8' }, h('summary', {}, `${title} (${list.length})`),
      h('div', { class: 'list mt8' }, ...list.map((p) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, p.name), h('div', { class: 'meta' }, why(p))), openBtn(p.id)))))
    : null;

  // Name claims (0012): someone signed up and said "I'm this person". Approve links their
  // login to that row; then they do the one-time setup.
  const claimRow = (c: (typeof claims)[number]) => h('div', { class: 'row' },
    h('div', { class: 'grow' }, h('b', {}, name(c.person_id)),
      h('div', { class: 'meta' }, `${c.email ?? 'No email'} · ${shortDate(c.created_at)}`)),
    h('button', { type: 'button', class: 'btn small primary', onclick: (() => act(() => decideClaim(c.id, true), `${name(c.person_id)} approved. They'll do setup next.`)) as EventListener }, 'Approve'),
    h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => decideClaim(c.id, false), 'Rejected.')) as EventListener }, 'Reject'));

  // Shoot check-ins: shoots today and the next 2 days with who's on them and their RSVP.
  const t0 = today();
  const soon = tickets.filter((t) => t.part === 'shoot' && t.person_id && t.day && t.day >= t0 && t.day <= addDays(t0, 2) && t.status !== 'cancelled');
  const answers = await rsvpsFor([...new Set(soon.map((t) => t.shoot_id).filter((x): x is string => !!x))]);
  const checkIn = (t: (typeof soon)[number]) => {
    const a = answers.find((x) => x.shoot_id === t.shoot_id && x.person_id === t.person_id)?.answer;
    const state = t.status === 'done' ? 'Wrapped' : t.status === 'in_progress' ? "I'm here" : a ? RSVP[a] ?? a : 'No answer';
    return h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, `${name(t.person_id)} · ${t.title}`), h('div', { class: 'meta' }, when(t) + (t.place ? ' · ' + t.place : ''))),
      h('span', { class: state === 'No answer' ? 'chip' : 'chip on' }, state));
  };

  // Ask Zuhayr inbox: reply, or reply and close.
  const needRow = (n: Need) => {
    const reply = h('input', { placeholder: 'Reply', value: n.reply ?? '', 'aria-label': 'Reply to ' + name(n.person_id) }) as HTMLInputElement;
    return h('div', { class: 'job' },
      h('div', { class: 'row-line' }, h('b', {}, `${n.kind} · ${n.people?.name ?? name(n.person_id)}`), h('span', { class: 'meta muted' }, shortDate(n.created_at))),
      h('p', {}, n.body),
      h('div', { class: 'actions' }, reply,
        h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => replyNeed(n.id, reply.value, false, me.id), 'Reply sent.')) as EventListener }, 'Reply'),
        h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => replyNeed(n.id, reply.value, true, me.id), 'Closed.')) as EventListener }, 'Reply and close')));
  };
  const openNeeds = needs.filter((n) => n.status === 'open');
  const answered = needs.filter((n) => n.status === 'done').slice(0, 5);

  // Hours waiting for approval, per person.
  const pending = lines.filter((l) => l.status === 'pending');
  const byPerson = new Map<string, number>();
  for (const l of pending) byPerson.set(l.person_id, (byPerson.get(l.person_id) ?? 0) + l.hours);

  // Edit queues, grouped by person.
  const queues = new Map<string, typeof queue>();
  for (const e of queue) queues.set(e.person_id, [...(queues.get(e.person_id) ?? []), e]);

  return h('div', {},
    h('h2', {}, 'Crew hub'),
    reach,

    h('div', { class: 'section', id: 'sec-approvals' }, h('h3', {}, `Approvals (${claims.length})`),
      claims.length ? h('div', { class: 'list' }, ...claims.map(claimRow)) : h('p', { class: 'empty' }, 'No name claims waiting.'),
      fold('Not signed up yet', notSignedUp, (p) => (p.email || p.phone ? 'Invited, not signed in yet' : 'Name not claimed yet')),
      fold('Signed in, setup not done', noSetup, () => 'Setup not done'),
      h('button', { type: 'button', class: 'btn small mt8', onclick: (() => ctx.go('people')) as EventListener }, 'Add or turn off people')),

    onboard,

    h('div', { class: 'section' }, h('h3', {}, "Everyone's pages"),
      active.length ? h('div', { class: 'list' }, ...active.map((p) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, p.name), h('div', { class: 'meta' }, p.role)), openBtn(p.id))))
        : h('p', { class: 'empty' }, 'No crew yet. Add people on the People page.')),

    h('div', { class: 'section', id: 'sec-requests' }, h('h3', {}, `Ask Zuhayr (${openNeeds.length})`),
      openNeeds.length ? h('div', { class: 'list' }, ...openNeeds.map(needRow)) : h('p', { class: 'empty' }, 'No open requests.'),
      answered.length ? h('div', { class: 'list mt8' }, ...answered.map((n) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, n.kind), ' ', n.body, n.reply ? h('div', { class: 'meta' }, 'Reply: ' + n.reply) : null),
        h('span', { class: 'chip' }, n.people?.name ?? '')))) : null),

    h('div', { class: 'section' }, h('h3', {}, 'Shoot check-ins, next 3 days'),
      soon.length ? h('div', { class: 'list' }, ...soon.map(checkIn)) : h('p', { class: 'empty' }, 'No crewed shoots in the next 3 days.')),

    h('div', { class: 'section' }, h('h3', {}, 'Hours waiting for approval'),
      byPerson.size ? h('div', { class: 'list' }, ...[...byPerson].map(([pid, hrs]) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, name(pid))), h('span', { class: 'chip on' }, `${hrs}h`))))
        : h('p', { class: 'empty' }, 'Nothing waiting.'),
      h('button', { type: 'button', class: 'btn small mt8', onclick: (() => ctx.go('pay')) as EventListener }, 'Approve on Pay')),

    h('div', { class: 'section' }, h('h3', {}, 'Feedback'),
      revs.length ? h('div', { class: 'list' }, ...revs.slice(0, 10).map((r) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, `${name(r.person_id)} · ${r.shoots?.title ?? 'Shoot'}`), r.note ? h('div', { class: 'meta' }, r.note) : null),
        h('span', { class: 'chip on' }, `${r.stars ?? '–'} / 5`))))
        : h('p', { class: 'empty' }, "No reviews yet. Rate crew on a past shoot's page in Schedule.")),

    h('div', { class: 'section' }, h('h3', {}, 'Edit queues'),
      queues.size ? h('div', { class: 'list' }, ...[...queues].map(([pid, es]) => h('div', { class: 'job' },
        h('div', { class: 'row-line' }, h('b', {}, name(pid)), h('span', { class: 'meta muted' }, `${es.length} open`)),
        h('ul', { class: 'parts' }, ...es.map((e) => h('li', {}, h('span', {}, e.project), h('small', { class: 'muted' }, [editStatus(e.status), e.due ? 'due ' + shortDate(e.due) : null].filter(Boolean).join(' · '))))))))
        : h('p', { class: 'empty' }, 'No edits in progress.')),

    h('div', { class: 'section' }, h('h3', {}, 'Board'),
      board.length ? h('div', { class: 'list' }, ...board.map((p) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, p.body, h('div', { class: 'meta' }, shortDate(p.created_at))),
        h('button', { type: 'button', class: 'btn small', onclick: (() => act(() => pinPost(p.id, !p.pinned), p.pinned ? 'Unpinned.' : 'Pinned.')) as EventListener }, p.pinned ? 'Unpin' : 'Pin'))))
        : h('p', { class: 'empty' }, 'Nothing posted. Post from Posts on the Team tab.')),

    await gearSection(me, refresh),
  );
}

/** People with push on at least one device (owner reads every row). null = couldn't load. */
async function pushPeople(): Promise<Set<string> | null> {
  const { data, error } = await supabase.from('push_subscriptions').select('person_id');
  return error ? null : new Set(((data ?? []) as { person_id: string }[]).map((r) => r.person_id));
}

function addDays(d: string, n: number): string { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); }
