// Pipeline (0057): one board from research to paid. Owner; partner without money unless
// settings.partner_money (the server leaves amounts and money reasons out); crew get null.
import { supabase } from './supabase';

export const STAGES = ['Researched', 'Contacted / Replied', 'Quoted', 'Booked', 'Crew set', 'Shot', 'Editing', 'Delivered', 'Paid'] as const;
/** Short names for the phone's stage strip. */
export const SHORT = ['Research', 'Contact', 'Quoted', 'Booked', 'Crew', 'Shot', 'Editing', 'Delivered', 'Paid'] as const;

export type Act = 'assign' | 'nudge' | 'delivered' | 'gotit' | 'notion' | 'queue' | 'proposal' | 'finalize' | 'shoot';
export type WhoKind = 'agent' | 'zuhayr' | 'crew' | 'slate' | 'none';

export interface Card {
  key: string; lead_id: string | null; shoot_id: string | null; client: string; stage: number; sub: 'replied' | 'contacted' | 'quoted' | 'yes' | null;
  since: string | null; who_kind: WhoKind; who: string | null; what: string; stuck: string | null; score: number;
  value: number | null; agent: string | null; source: string | null; niche: string | null; day: string | null; url: string | null;
  act: Act; act_ticket: string | null; act_label: string; recent: boolean; red: boolean;
}
export interface StageCount { stage: number; label: string; count: number; stuck: number; value: number | null }
export interface Month { researched: number; contacted: number; quoted: number; booked: number; delivered: number; paid: number; booked_value: number | null; collected: number | null }
export interface Board { at: string; money: boolean; stages: StageCount[]; stuck: number; month: Month; people: { id: string; name: string; kind: 'agent' | 'crew' }[]; cards: Card[] }
export interface Filter { stuck?: boolean; stage?: number; who?: string; week?: boolean }

/** The board. null = didn't load (or not allowed). */
export async function pipelineBoard(f: Filter = {}): Promise<Board | null> {
  const { data, error } = await supabase.rpc('pipeline_board', { filter: f });
  return error || !data ? null : (data as Board);
}

export interface DealTicket {
  id: string; part: 'shoot' | 'edit' | 'design'; kind: string | null; title: string; status: string; person_id: string | null; holder: string | null;
  due: string | null; uploaded_at: string | null; delivered_at: string | null; seen_at: string | null; revisions: number | null; changes: boolean | null; review_link: string | null;
}
export interface DealShoot {
  id: string; title: string; day: string; start_time: string | null; call_time: string | null; place: string | null; status: string; brief: boolean;
  folders: { folder?: string; raw?: string; edits?: string; delivery?: string; final?: string; status?: string } | null;
  tickets: DealTicket[]; deliverables: { id: string; deliverable: string; type: string | null; step: string | null; due: string | null; holder: string | null }[];
}
export interface Deal {
  money: boolean; owner: boolean;
  card: (Card & { stage_label: string }) | null;
  lead: null | {
    id: string; business: string; url: string | null; status: string | null; deal_stage: string | null; heat: number | null; source: string | null;
    owner_chat: string | null; deal_type: string | null; agent: { id: string; name: string } | null; deal_date: string | null; next_follow_up: string | null;
    next_move: string | null; move_due: string | null; contacted_at: string | null; edited_at: string | null; notes: string | null;
    value?: number | null; pay_status?: string | null; deposit?: number | null; pay_due?: string | null; collected?: number | null; paid_on?: string | null;
    owed?: number; got_it?: { at: string; amount: number; notion_at: string | null } | null;
  };
  stages: { stage: string; at: string }[];
  quotes: { id: string; at: string; picked: string | null; status: string | null; price: number | null }[];
  finalize: { id: string; status: string; day: string | null; service: string | null; shoot_url: string | null; error: string | null; auto: boolean; at: string; price: number | null; deposit: number | null }[];
  proposals: { id: string; source: string; client: string; day: string | null; start_time: string | null; status: string; at: string; quote: string | null }[];
  shoots: DealShoot[];
  reminders: { id: string; kind: string; at: string; done_at: string | null; title: string | null }[];
  notes: { id: string; agent: string; kind: string; at: string; link: string | null; title: string | null; body: string | null }[];
  agents: { id: string; name: string }[] | null;
}

/** One deal: by Notion lead id or by shoot. null = not found / not allowed / didn't load. */
export async function pipelineDeal(lead: string | null, shoot: string | null): Promise<Deal | null> {
  const { data, error } = await supabase.rpc('pipeline_deal', { lead, shoot });
  return error || !data ? null : (data as Deal);
}

/** Stuck count (+ top 3) for Home and Remote. null for crew or when it didn't load. */
export interface Stuck { count: number; top: { reason: string; client: string; key: string }[] }
export async function pipelineStuck(): Promise<Stuck | null> {
  const { data, error } = await supabase.rpc('pipeline_stuck');
  return error || !data ? null : (data as Stuck);
}

/** Nudge whoever holds the part (owner). Returns [error, first name]. */
export async function pipelineNudge(ticket: string): Promise<[string | null, string | null]> {
  const { data, error } = await supabase.rpc('pipeline_nudge', { ticket });
  if (!error) return [null, data as string];
  const m = /TOO_SOON/.test(error.message) ? 'Already nudged in the last 6 hours.'
    : /NO_PERSON/.test(error.message) ? 'Nobody has that part yet. Assign it first.'
    : /NOT_FOUND/.test(error.message) ? 'That part is done or gone. Pull down to refresh.'
    : /OWNER_ONLY/.test(error.message) ? 'Only Zuhayr can nudge.' : "That didn't go through. Try again.";
  return [m, null];
}

/** Ready text for "Queue for <agent>": the agent edits nothing until its next run. */
export function queueText(c: Pick<Card, 'stage' | 'sub' | 'client'>): string {
  if (c.stage === 1) return `Send ${c.client} a first message.`;
  if (c.stage === 2 && c.sub === 'replied') return `${c.client} replied. Answer them today.`;
  if (c.stage === 2) return `Follow up with ${c.client}.`;
  return `Follow up with ${c.client} on the quote.`;
}

/** Card counts per stage for one list of cards (after filters). */
export function byStage(cards: Card[]): Card[][] {
  const out: Card[][] = STAGES.map(() => []);
  for (const c of cards) if (c.stage >= 1 && c.stage <= 9) out[c.stage - 1].push(c);
  return out;
}
