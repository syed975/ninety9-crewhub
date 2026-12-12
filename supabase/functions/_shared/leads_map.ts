// Notion "Leads" page → one leads_mirror row (0034). Pure, so it's unit-tested (leads_map_test.ts).
// Only the fields Command's Sales cards use, plus Notes (0051: the client's intake answers, for
// the brief editor's lead panel; the table is owner only). Email and phone are never mapped here (0056: leads.ts keeps only SHA-256 match keys, lead_keys.ts). LEAD_PROPS is the one place to fix if a Notion property is renamed.
import { centralParts } from './mapping.ts';
import { dateRange, numberOf, plain, type NotionPage } from './notion.ts';

export const LEAD_PROPS = {
  business: 'Business',        // title
  stage: 'Stage',              // number, heat 0-12
  status: 'Status',            // select: New / Contacted / Meeting booked / Proposal sent / Won / Lost
  warm: 'Warm',                // checkbox (the "Warm leads" view filters on it)
  jobValue: 'Job value',       // number ($)
  source: 'Source',            // select
  dealType: 'Deal type',       // select: One-off / Retainer (client kind for MEGA folders, 0037)
  followUp: 'Next follow-up',  // date
  dealStage: 'Deal stage',     // select (Deal Desk): Warm / Quoted / Yes / Approved / Signed / Deposit / Booked / Delivered / Closed-out / Lost
  ownerChat: 'Owner chat',     // select
  dealDate: 'Deal date',       // date
  crew: 'Crew',                // text
  nextMove: 'Next move',       // text
  moveDue: 'Move due',         // date
  payStatus: 'Pay status',     // select
  deposit: 'Deposit',          // number ($)
  payDue: 'Pay due',           // date
  collected: 'Collected',      // number ($)
  paidOn: 'Paid on',           // date
  notes: 'Notes',              // text: intake answers (0051)
} as const;

export type LeadRow = {
  notion_id: string; business: string; stage: number | null; status: string | null; warm: boolean;
  job_value: number | null; source: string | null; deal_type: string | null; next_follow_up: string | null; url: string;
  deal_stage: string | null; owner_chat: string | null; deal_date: string | null; crew: string | null;
  next_move: string | null; move_due: string | null; pay_status: string | null; deposit: number | null;
  pay_due: string | null; collected: number | null; paid_on: string | null; notes: string | null; edited_at: string;
};

const txt = (s: string, n = 500) => (s.trim() ? s.trim().slice(0, n) : null);
const dayOf = (prop: NotionPage['properties'][string] | undefined) => centralParts(dateRange(prop).start).day;
// Notion's markdown escapes ("\$600") sometimes end up in text fields; show them plain.
const unescape = (s: string | null) => (s ? s.replace(/\\([$~*_])/g, '$1') : s);

export function leadRow(page: NotionPage, P = LEAD_PROPS): LeadRow {
  const p = page.properties;
  return {
    notion_id: page.id,
    business: unescape(txt(plain(p[P.business]), 200)) ?? 'Lead',
    stage: numberOf(p[P.stage]),
    status: txt(plain(p[P.status]), 40),
    warm: p[P.warm]?.type === 'checkbox' ? Boolean(p[P.warm].checkbox) : false,
    job_value: numberOf(p[P.jobValue]),
    source: txt(plain(p[P.source]), 60),
    deal_type: txt(plain(p[P.dealType]), 40),
    next_follow_up: dayOf(p[P.followUp]),
    url: page.url ?? `https://www.notion.so/${page.id.replace(/-/g, '')}`,
    deal_stage: txt(plain(p[P.dealStage]), 40),
    owner_chat: txt(plain(p[P.ownerChat]), 60),
    deal_date: dayOf(p[P.dealDate]),
    crew: txt(plain(p[P.crew]), 200),
    next_move: unescape(txt(plain(p[P.nextMove]), 500)),
    move_due: dayOf(p[P.moveDue]),
    pay_status: txt(plain(p[P.payStatus]), 40),
    deposit: numberOf(p[P.deposit]),
    pay_due: dayOf(p[P.payDue]),
    collected: numberOf(p[P.collected]),
    paid_on: dayOf(p[P.paidOn]),
    notes: unescape(txt(plain(p[P.notes]), 4000)),
    edited_at: page.last_edited_time,
  };
}

/**
 * Which leads the mirror keeps: everything Command shows and nothing else (the cold list
 * stays in Notion). A live deal, the warm pipeline, or stage 4+ (contacted and up).
 * Stage 0 / Lost and stages 1-3 (identified, not yet contacted) are left out.
 */
export function keepLead(r: LeadRow): boolean {
  if (r.deal_stage) return true;
  if (r.warm) return true;
  return (r.stage ?? 0) >= 4 && r.status !== 'Lost';
}

/** The Notion query filter with the same rule, so a full read only pulls these rows. */
export const KEEP_FILTER = {
  or: [
    { property: LEAD_PROPS.dealStage, select: { is_not_empty: true } },
    { property: LEAD_PROPS.warm, checkbox: { equals: true } },
    { property: LEAD_PROPS.stage, number: { greater_than_or_equal_to: 4 } },
  ],
};
