// Edit board (0028): reads and the review steps. Every move goes through a database function
// (edit_start, edit_send_for_review, edit_review), which checks who may do it, writes the
// review history (edit_reviews) and tells the editor or Zuhayr. RLS decides what each
// person reads: crew their own edits, partner everyone's but Zuhayr's, owner all.
import { supabase } from './supabase';
import { remember } from './offline';

export const STEPS = ['Not started', 'In progress', 'In review', 'Delivered'] as const;
export type Step = (typeof STEPS)[number];

export interface BoardEdit {
  id: string; person_id: string; editor: string | null; title: string; client: string | null;
  due: string | null; status: Step; revisions: number; changes_requested: boolean;
  review_link: string | null; delivery_link: string | null; note: string | null; last_note: string | null;
  est_hours: number | null; ticket_id: string | null; updated_at: string;
}
export interface ReviewRow { id: string; edit_id: string; decision: 'sent' | 'approved' | 'changes'; note: string | null; link: string | null; at: string; people?: { name: string } | null }

/** Same rule as review_link_ok() in 0028: https Frame.io, Google Drive or MEGA. */
export const linkOk = (u: string) =>
  u.length <= 500 && /^https:\/\/([a-z0-9-]+\.)*(frame\.io|f\.io|drive\.google\.com|mega\.nz|mega\.io)(\/\S*)?$/i.test(u.trim());

const MSG: Record<string, string> = {
  NOT_YOURS: "That edit isn't yours.",
  NOT_LEAD: 'Only Zuhayr (or Huzaifa, for crew edits) can review this.',
  BAD_STEP: 'That edit already moved. Pull down to refresh.',
  BAD_LINK: 'Use an https link to Frame.io, Google Drive or MEGA.',
  NOTE_NEEDED: 'Say what needs to change.',
  REVIEW_ONLY: 'That step goes through review.',
};
function fail(error: { message: string } | null): string | null {
  if (!error) return null;
  const k = Object.keys(MSG).find((c) => error.message.includes(c));
  return k ? MSG[k] : error.message;
}

/** Board rows: everything not delivered, plus deliveries from the last 30 days. null = failed, nothing saved. */
export async function editBoard(): Promise<BoardEdit[] | null> {
  const { data, error } = await supabase.rpc('edit_board', { days: 30 });
  return remember<BoardEdit[] | null>('edit_board', error ? null : (data as BoardEdit[]) ?? [], null);
}

/** Review history for some edits, newest first. Versions (lib/versions.ts) are worked out from it. */
export async function reviewsFor(ids: string[]): Promise<ReviewRow[]> {
  if (!ids.length) return [];
  const { data } = await supabase.from('edit_reviews').select('id, edit_id, decision, note, link, at, people!by_id(name)')
    .in('edit_id', ids).order('at', { ascending: false }).limit(1000);
  return (data as unknown as ReviewRow[]) ?? [];
}

export async function startEdit(id: string): Promise<string | null> {
  return fail((await supabase.rpc('edit_start', { edit: id })).error);
}

export async function sendForReview(id: string, link: string): Promise<string | null> {
  if (!linkOk(link)) return MSG.BAD_LINK;
  return fail((await supabase.rpc('edit_send_for_review', { edit: id, link: link.trim() })).error);
}

/** Approve. An empty link is fine when the shoot has MEGA folders: the server uses its
 *  Delivery link (0035, 0037); otherwise it answers BAD_LINK. */
export async function approveEdit(id: string, link: string, note = ''): Promise<string | null> {
  if (link.trim() && !linkOk(link)) return MSG.BAD_LINK;
  return fail((await supabase.rpc('edit_review', { edit: id, decision: 'approved', note: note.trim() || null, link: link.trim() || null })).error);
}

export async function requestChanges(id: string, note: string): Promise<string | null> {
  if (!note.trim()) return MSG.NOTE_NEEDED;
  return fail((await supabase.rpc('edit_review', { edit: id, decision: 'changes', note: note.trim(), link: null })).error);
}
