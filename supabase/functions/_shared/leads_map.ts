// Notion "Leads" page → one leads_mirror row (0034). Pure, so it's unit-tested (leads_map_test.ts).
// Only the fields Command's Sales cards use, plus Notes (0051: the client's intake answers, for
// the brief editor's lead panel; the table is owner only). Email and phone are never mapped here (0056: leads.ts keeps only SHA-256 match keys, lead_keys.ts). LEAD_PROPS is the one place to fix if a Notion property is renamed.
import { centralParts } from './mapping.ts';
import { dateRange, numberOf, plain, type NotionPage } from './notion.ts';
import { lastTag, tagTrail } from './stage_tags_text.ts';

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
  notes: 'Notes',              // text: intake answers (0051); agents' [TAGS] (0059)
  industry: 'Industry',        // text: the niche (0059, Research)
  leadCost: 'Lead cost',       // number ($): what the lead cost (0059, owner only)
  contact: 'Lead Contact',     // text: the person (F64: the short name on Who owes us)
} as const;

export type LeadRow = {
  notion_id: string; business: string; stage: number | null; status: string | null; warm: boolean;
  job_value: number | null; source: string | null; deal_type: string | null; next_follow_up: string | null; url: string;
  deal_stage: string | null; owner_chat: string | null; deal_date: string | null; crew: string | null;
  next_move: string | null; move_due: string | null; pay_status: string | null; deposit: number | null;
  pay_due: string | null; collected: number | null; paid_on: string | null; notes: string | null; edited_at: string;
  // 0059: Research and Stage from tags
  industry: string | null; lead_cost: number | null; note_tags: string | null; notion_created_at: string | null;
  lead_contact: string | null; // F64 (0076)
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
    industry: txt(plain(p[P.industry]), 100),
    lead_cost: numberOf(p[P.leadCost]),
    note_tags: tagTrail(plain(p[P.notes])), // from the full Notes, so a cut Notes keeps its last tag
    notion_created_at: createdAt(page),
    lead_contact: unescape(txt(plain(p[P.contact]), 120)),
  };
}

/**
 * F64: the page's created time. The page object's created_time, else a "Created time" type
 * property if Leads has one, else null. null is never written over a known value (leads.ts).
 */
export function createdAt(page: NotionPage): string | null {
  if (page.created_time) return page.created_time;
  const prop = Object.values(page.properties ?? {}).find((x) => x?.type === 'created_time');
  return (prop?.created_time as string | undefined) ?? null;
}

/**
 * Which leads the mirror keeps: everything Command shows and nothing else (the cold list
 * stays in Notion). A live deal, the warm pipeline, stage 4+ (contacted and up), and (0059)
 * Status contacted or later or tagged Notes. Lost and untagged, uncontacted stages 0-3 stay out.
 */
export function keepLead(r: LeadRow): boolean {
  if (r.deal_stage) return true;
  if (r.warm) return true;
  if (r.status === 'Lost') return false;
  // 0059: contacted by Status, or tagged by an agent, even while Stage is still below 4, so
  // Stage from tags can move it (a lead whose last tag is LOST stays out unless stage 4+).
  if (CONTACTED.includes(r.status ?? '')) return true;
  if (r.note_tags && lastTag(r.note_tags) !== 'LOST') return true;
  return (r.stage ?? 0) >= 4;
}

const CONTACTED = ['Contacted', 'Meeting booked', 'Proposal sent', 'Won'];

/** The Notion query filter with the same rule, so a full read only pulls these rows. */
export const KEEP_FILTER = {
  or: [
    { property: LEAD_PROPS.dealStage, select: { is_not_empty: true } },
    { property: LEAD_PROPS.warm, checkbox: { equals: true } },
    { property: LEAD_PROPS.stage, number: { greater_than_or_equal_to: 4 } },
    // 0059: contacted by Status, or tagged in Notes (keepLead drops a last tag of LOST).
    ...CONTACTED.map((s) => ({ property: LEAD_PROPS.status, select: { equals: s } })),
    ...['[REPLIED]', '[INTERESTED]', '[CALL OWED]', '[CALL BOOKED]', '[PROPOSAL SENT]', '[AGREED]', '[NO REPLY]']
      .map((t) => ({ property: LEAD_PROPS.notes, rich_text: { contains: t } })),
  ],
};

/**
 * F61 (0072): a researched lead nobody has messaged yet (Status New or empty, no deal, not warm,
 * Stage under 4, no agent tag). These stay out of leads_mirror (everything that reads the mirror
 * treats a row as contacted) and go to lead_research, which only the Pipeline's Research count reads.
 */
export function researchLead(r: LeadRow): boolean {
  return !keepLead(r) && (r.status ?? 'New') === 'New';
}

/** lead_research row (no contact details, no notes). */
export function researchRow(r: LeadRow) {
  return { notion_id: r.notion_id, business: r.business, industry: r.industry, source: r.source, owner_chat: r.owner_chat,
           url: r.url, notion_created_at: r.notion_created_at };
}

/** The Notion filter for a full read of research leads (researchLead() still decides). */
export const RESEARCH_FILTER = {
  and: [
    { property: LEAD_PROPS.status, select: { equals: 'New' } },
    { property: LEAD_PROPS.dealStage, select: { is_empty: true } },
    { property: LEAD_PROPS.warm, checkbox: { equals: false } },
  ],
};
