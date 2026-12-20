// Booking intake (owner + partner): what came in through the Notion booking form, read only.
// New and Reviewed first; Booked and Declined folded below. "Make quote" opens Quotes with the
// form filled in from the request. Budgets, Deal Desk notes and contact details show for
// Zuhayr only (booking_intake_private, owner-only RLS). Nothing is written to Notion.
import '../styles/office.css';
import { h } from '../lib/dom';
import { intakePrivate, intakes, type Intake, type IntakePrivate } from '../lib/booking';
import type { Ctx } from '../modules/types';
import { prefillQuote } from './quote';
import { dateTime, shortDate } from './fmt';

const SERVICE: Record<string, string> = {
  'video': 'video', 'photo': 'photo', 'photo + video': 'both', 'live stream': 'video', 'headshots': 'photo',
};
const TYPE: Record<string, string> = { 'editing only': 'edit', 'monthly content plan': 'plan' };

export async function bookingScreen(ctx: Ctx): Promise<HTMLElement> {
  const owner = ctx.me.role === 'owner';
  if (!owner && ctx.me.role !== 'partner') return h('p', { class: 'empty' }, 'Booking intake is for Zuhayr and Huzaifa.');
  const [rows, priv] = await Promise.all([intakes(), owner ? intakePrivate() : Promise.resolve(new Map<string, IntakePrivate>())]);
  if (rows === null) {
    return h('div', { class: 'section' }, h('p', { class: 'empty' }, 'Booking intake didn\'t load.'),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
  }
  if (!rows.length) {
    return h('div', { class: 'section' }, h('p', { class: 'empty' }, 'No booking requests yet. New form entries show here within 5 minutes.'));
  }
  // Quotes shows client prices: the partner only gets the button when Zuhayr turned pay on.
  const canQuote = owner || ctx.partnerMoney;
  const isOpen = (r: Intake) => !/booked|declined/i.test(r.status ?? '');
  const open = rows.filter(isOpen);
  const closed = rows.filter((r) => !isOpen(r));
  const card = (r: Intake) => intakeCard(r, priv.get(r.notion_id) ?? null, canQuote, ctx);
  return h('div', { class: 'booking' },
    h('section', { class: 'section' }, h('h3', {}, `Open (${open.length})`),
      open.length ? h('div', { class: 'list' }, ...open.map(card)) : h('p', { class: 'empty' }, 'Nothing new. Requests from the booking form land here.')),
    closed.length ? h('details', { class: 'fold section' }, h('summary', {}, `Booked or declined (${closed.length})`),
      h('div', { class: 'list mt8' }, ...closed.map(card))) : null,
    h('p', { class: 'meta muted' }, 'Read only. Status changes happen in Notion.'));
}

function intakeCard(r: Intake, p: IntakePrivate | null, canQuote: boolean, ctx: Ctx): HTMLElement {
  const who = [r.client, r.business].filter(Boolean).join(' · ') || 'No name';
  const when = r.day ? `${shortDate(r.day)}${r.start_time ? ', ' + r.start_time : ''}${r.end_time ? '–' + r.end_time : ''}` : 'No date';
  const status = r.status || 'New';
  return h('div', { class: 'bintake' },
    h('div', { class: 'bintake-head' }, h('b', {}, who), h('span', { class: /new/i.test(status) ? 'chip new' : 'chip' }, status)),
    h('div', { class: 'meta' }, [r.service, when, r.location].filter(Boolean).join(' · ')),
    r.what_for ? h('div', {}, r.what_for) : null,
    r.deliverables.length ? h('div', { class: 'meta' }, 'Wants: ' + r.deliverables.join(', ')) : null,
    r.need_by ? h('div', { class: 'meta' }, 'Needs it by ' + shortDate(r.need_by)) : null,
    r.must_have ? h('div', { class: 'meta' }, 'Must-have: ' + r.must_have) : null,
    p ? privateLines(p) : null,
    h('div', { class: 'meta' }, [r.shoot_linked ? 'Linked to a shoot' : null, r.submitted_at ? 'Sent ' + dateTime(r.submitted_at) : null].filter(Boolean).join(' · ')),
    h('div', { class: 'actions' },
      canQuote ? h('button', { type: 'button', class: 'btn primary', onclick: (() => {
        prefillQuote(quoteFrom(r, p));
        ctx.go('quote');
      }) as EventListener }, 'Make quote') : null,
      r.notion_url ? h('a', { class: 'btn', href: r.notion_url, target: '_blank', rel: 'noopener' }, 'Open in Notion') : null));
}

// Zuhayr only: budget, Deal Desk notes, contact.
function privateLines(p: IntakePrivate): HTMLElement {
  return h('div', { class: 'meta' }, [
    p.budget ? 'Budget: ' + p.budget : null,
    p.routed ? 'Deal Desk: ' + p.routed : null,
    p.on_site_contact ? 'On site: ' + p.on_site_contact : null,
    [p.email, p.phone].filter(Boolean).join(', ') || null,
    p.anything_else ? 'Notes: ' + p.anything_else : null,
  ].filter(Boolean).join(' · '));
}

/** The request as Quotes form values + a message the quote engine can read. */
export function quoteFrom(r: Intake, p: IntakePrivate | null): { lead: string; text: string; f: Record<string, string> } {
  const f: Record<string, string> = {};
  const svc = (r.service ?? '').toLowerCase();
  if (SERVICE[svc]) f.service = SERVICE[svc];
  if (TYPE[svc]) f.type = TYPE[svc];
  if (r.day) f.date = r.day;
  const hrs = hoursBetween(r.start_time, r.end_time);
  if (hrs) f.hours = String(hrs);
  const text = [
    r.service ? `${r.service}.` : null,
    r.what_for,
    r.day ? `Date: ${r.day}${r.start_time ? ' ' + r.start_time : ''}${r.end_time ? ' to ' + r.end_time : ''}.` : null,
    r.location ? `Location: ${r.location}.` : null,
    r.deliverables.length ? `Deliverables: ${r.deliverables.join(', ')}.` : null,
    r.must_have ? `Must-have shots: ${r.must_have}` : null,
    p?.budget ? `Budget: ${p.budget}.` : null,
    p?.anything_else ?? null,
  ].filter(Boolean).join('\n');
  return { lead: r.business || r.client || '', text, f };
}

/** "6 PM" → "9:30 PM" = 3.5. Null when either can't be read or it runs past midnight. */
export function hoursBetween(a: string | null, b: string | null): number | null {
  const t = (s: string | null) => {
    const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m?\.?$/i.exec((s ?? '').trim());
    if (!m) return null;
    return ((Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0)) * 60 + Number(m[2] ?? 0);
  };
  const x = t(a), y = t(b);
  if (x === null || y === null || y <= x) return null;
  return Math.round(((y - x) / 60) * 2) / 2;
}
