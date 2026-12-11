// Notion "Booking Intake" page → the two CrewHub rows (0025). Pure, so it's unit-tested.
//
// pub  → booking_intake: what the owner AND the partner see (no money, no contact details).
// priv → booking_intake_private: owner only (budget, Deal Desk notes, email/phone, extra notes).
// INTAKE_PROPS is the one place to fix if a Notion property is renamed.
import { centralParts } from './mapping.ts';
import { dateRange, plain, relationIds, type NotionPage } from './notion.ts';

export const INTAKE_PROPS = {
  name: 'Your name',              // title
  business: 'Business or organization',
  service: 'Service',             // select
  date: 'Date',                   // date
  start: 'Start time',            // text
  end: 'End time',                // text
  location: 'Location',
  status: 'Status',               // status: New / Reviewed / Booked / Declined
  deliverables: 'Deliverables',   // multi_select
  needBy: 'Need it by',           // date
  whatFor: 'What is it for',
  mustHave: 'Must-have shots',
  shoot: 'Shoot',                 // relation to Shoots
  submitted: 'Submitted',         // created_time
  // owner only
  budget: 'Budget',
  routed: 'Routed',
  email: 'Email',
  phone: 'Phone',
  onSite: 'On-site contact',
  anythingElse: 'Anything else',
} as const;

export type IntakePublic = {
  notion_id: string; client: string | null; business: string | null; service: string | null;
  day: string | null; start_time: string | null; end_time: string | null; location: string | null;
  status: string | null; deliverables: string[]; need_by: string | null; what_for: string | null;
  must_have: string | null; shoot_linked: boolean; submitted_at: string | null; notion_url: string | null;
  edited_at: string;
};
export type IntakePrivate = {
  notion_id: string; budget: string | null; routed: string | null; email: string | null;
  phone: string | null; on_site_contact: string | null; anything_else: string | null;
};

const txt = (s: string) => (s.trim() ? s.trim().slice(0, 2000) : null);

export function intakeRows(page: NotionPage, P = INTAKE_PROPS): { pub: IntakePublic; priv: IntakePrivate } {
  const p = page.properties;
  const when = centralParts(dateRange(p[P.date]).start);
  const ms = p[P.deliverables];
  const sub = p[P.submitted];
  return {
    pub: {
      notion_id: page.id,
      client: txt(plain(p[P.name])),
      business: txt(plain(p[P.business])),
      service: txt(plain(p[P.service])),
      day: when.day,
      // The form has its own time boxes; a datetime on Date is the fallback.
      start_time: txt(plain(p[P.start])) ?? when.time,
      end_time: txt(plain(p[P.end])),
      location: txt(plain(p[P.location])),
      status: txt(plain(p[P.status])),
      deliverables: ms?.type === 'multi_select' ? (ms.multi_select as { name: string }[]).map((o) => o.name) : [],
      need_by: centralParts(dateRange(p[P.needBy]).start).day,
      what_for: txt(plain(p[P.whatFor])),
      must_have: txt(plain(p[P.mustHave])),
      shoot_linked: relationIds(p[P.shoot]).length > 0,
      submitted_at: sub?.type === 'created_time' ? sub.created_time ?? null : null,
      notion_url: page.url ?? `https://www.notion.so/${page.id.replace(/-/g, '')}`,
      edited_at: page.last_edited_time,
    },
    priv: {
      notion_id: page.id,
      budget: txt(plain(p[P.budget])),
      routed: txt(plain(p[P.routed])),
      email: txt(plain(p[P.email])),
      phone: txt(plain(p[P.phone])),
      on_site_contact: txt(plain(p[P.onSite])),
      anything_else: txt(plain(p[P.anythingElse])),
    },
  };
}
