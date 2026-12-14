// Sales desk → Due today (F38, 0056). Booking Intake items first (matched to a lead, or new),
// then every lead due a follow-up today or earlier, grouped by the agent that owns it. Slate
// never messages anyone from here: the follow-up itself stays with the sales chat.
import '../styles/aitocode.css';
import { h } from '../lib/dom';
import { dayShort, ago } from '../lib/when';
import { undoable } from '../lib/undo';
import { byAgent, deskItemDone, type DeskItem, type DueLead, type SalesDue } from '../lib/salesdue';

const ext = (label: string, url: string | null, cls = 'btn small') =>
  (url && /^https:\/\//.test(url) ? h('a', { class: cls, href: url, target: '_blank', rel: 'noopener' }, label) : null);

export function dueTab(d: SalesDue | null, reload: () => Promise<void>): HTMLElement {
  if (!d) return h('div', {}, h('p', { class: 'empty' }, "Due today didn't load."),
    h('button', { type: 'button', class: 'btn small', onclick: (() => void reload()) as EventListener }, 'Try again'));
  return h('div', { class: 'a2c-due' }, intake(d, reload), followups(d));
}

function intake(d: SalesDue, reload: () => Promise<void>): HTMLElement {
  const sec = h('section', { class: 'section', id: 'sec-intake' }, h('h3', {}, 'Booking intake'));
  if (!d.items.length) {
    sec.append(h('p', { class: 'empty' }, d.intake_on ? 'No new intake. New rows show here within 5 minutes.' : 'Intake matcher is off in Autopilot.'));
    return sec;
  }
  sec.append(h('ul', { class: 'sd-rows' }, ...d.items.map((i) => item(i, reload))));
  return sec;
}

function item(i: DeskItem, reload: () => Promise<void>): HTMLElement {
  const li = h('li', { class: 'sd-lead' },
    h('div', { class: 'sd-top' }, h('b', { class: 'sd-nm' }, i.title),
      h('span', { class: 'chip ' + (i.kind === 'intake_matched' ? 'ok' : 'in') }, i.kind === 'intake_matched' ? `Matched by ${i.how ?? 'name'}` : 'New')),
    h('p', { class: 'meta' }, ago(i.created_at),
      i.kind === 'intake_matched' ? (i.reviewed ? ' · set Reviewed in Notion' : i.error ? '' : ' · setting Reviewed in Notion') : ' · no lead yet: reply through the owner chat'),
    i.error ? h('p', { class: 'meta ap-err' }, `Notion: ${i.error}`) : null);
  const done = h('button', { type: 'button', class: 'btn small ghost' }, 'Done') as HTMLButtonElement;
  done.onclick = () => undoable('Done.', { apply: () => { li.hidden = true; }, revert: () => { li.hidden = false; },
    commit: () => deskItemDone(i.id), after: (err) => { if (!err) void reload(); } });
  li.append(h('div', { class: 'sd-acts' }, ext('Open intake', i.intake_url), ext('Open lead', i.lead_url), done));
  return li;
}

function followups(d: SalesDue): HTMLElement {
  const sec = h('section', { class: 'section', id: 'sec-followups' }, h('h3', {}, 'Follow-ups due'));
  if (!d.on) return (sec.append(h('p', { class: 'empty' }, 'Follow-up list is off in Autopilot.')), sec);
  if (!d.followups.length) return (sec.append(h('p', { class: 'empty' }, 'No follow-ups due today.')), sec);
  sec.append(h('p', { class: 'meta muted' }, 'From Notion Leads, Next follow-up today or earlier. The sales chats read the same list from the brain.'),
    h('div', { class: 'sd-groups' }, ...byAgent(d.followups).map((g) => h('section', { class: 'sd-group' },
      h('div', { class: 'sd-ghead' }, h('h3', {}, g.agent), h('span', { class: 'chip' }, `${g.rows.length} due`)),
      h('ul', { class: 'sd-rows' }, ...g.rows.map(row))))));
  return sec;
}

function row(l: DueLead): HTMLElement {
  const late = l.days_late > 0;
  return h('li', { class: 'sd-lead', id: 'due-' + l.lead_id },
    h('div', { class: 'sd-top' }, ext(l.business, l.url, 'sd-nm') ?? h('b', { class: 'sd-nm' }, l.business),
      l.status ? h('span', { class: 'chip' }, l.status) : null),
    h('p', { class: 'meta' }, h('span', { class: late ? 'late' : '' }, late ? `${l.days_late} day${l.days_late === 1 ? '' : 's'} late · was ${dayShort(l.follow_up)}` : 'Due today'),
      l.deal_stage ? ` · ${l.deal_stage}` : ''),
    l.next_move ? h('p', { class: 'sd-move' }, `Next: ${l.next_move}`) : null);
}
