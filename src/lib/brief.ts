// Job brief (0048): what to do on each shoot and edit. Reads and writes go through the
// functions in 0048; RLS decides who gets what (crew: jobs they hold; the on-site contact only
// with a shoot part on it; open jobs a summary).
import { supabase } from './supabase';
import { remember } from './offline';
import type { Deliverable } from './briefpkg';
import type { LeadNotes } from './leadnotes';

export interface BriefBody {
  end_time?: string; address?: string; parking?: string; access?: string; arrive_early?: number;
  package?: string; deliverables?: Deliverable[]; due?: string; platforms?: string;
  must_shots?: string; must_people?: string; featured?: string; avoid?: string; cultural?: string;
  refs?: string[]; music?: string; brand?: string; brand_link?: string;
  dress?: string; gear?: string[]; roles?: Record<string, 'lead' | 'second'>; rules?: string;
  revisions?: number; captions?: boolean; logo_outro?: boolean; editor_notes?: string;
  due_days?: number; // templates only
}
export interface BriefShoot { kind: string | null; day: string | null; start_time: string | null; end_time: string | null; call_time: string | null; place: string | null; parking: string | null; est_hours: number }
export type Folders = Partial<Record<'Raw' | 'Photos' | 'Short form' | 'Long form' | 'Graphics' | 'Delivery', string>>;
export interface Brief {
  id: string | null; version: number; from_template: boolean; edited_at?: string | null; body: BriefBody;
  template: { type: string; client_kind: string } | null;
  contact: { name: string | null; phone: string | null } | null; can_contact: boolean;
  lead: boolean; holder: boolean; updated: boolean; folders: Folders; shoot: BriefShoot | null;
  seen: { person_id: string; name: string; seen: boolean; part: string }[];
}
export interface BriefSummary { summary: { type: string | null; hours: number; deliverables: Deliverable[] } }
export interface TicketBrief { ticket_id: string; brief_id: string; version: number; body: BriefBody; folders: Folders; updated: boolean }
export interface HomeBriefs {
  missing?: { shoot_id: string; title: string; day: string; start_time: string | null; missing: string[] }[];
  dayof?: { shoot_id: string; brief_id: string; body: BriefBody; contact: Brief['contact']; updated: boolean; shoot: BriefShoot } | null;
  updated?: { brief_id: string; shoot_id: string | null; title: string }[];
}
export interface Template { id: string; type: string; client_kind: string; body: BriefBody; source: string | null; updated_at: string }

/** Plain words for the errors 0048 raises. */
export function briefError(e: { message: string } | null): string | null {
  if (!e) return null;
  if (/BAD_LINK/.test(e.message)) return 'Links must start with https://';
  if (/BAD_DELIVERABLE/.test(e.message)) return 'Pick a kind for every deliverable.';
  if (/OWNER_ONLY/.test(e.message)) return 'Only Zuhayr can change briefs.';
  if (/NOT_FOUND/.test(e.message)) return 'This job is gone.';
  return "Didn't save. Try again.";
}

/** The brief for a shoot (or a job with no shoot), as this person may see it. Kept for offline. */
export async function jobBrief(shoot: string | null, grp: string | null = null): Promise<Brief | BriefSummary | null> {
  const { data, error } = await supabase.rpc('job_brief', { shoot, grp });
  return remember<Brief | BriefSummary | null>(`brief:${shoot ?? grp}`, error ? null : (data as Brief | BriefSummary | null), null);
}
export const isSummary = (b: Brief | BriefSummary | null): b is BriefSummary => !!b && 'summary' in b;

export async function ticketBriefs(ids: string[]): Promise<Map<string, TicketBrief>> {
  if (!ids.length) return new Map();
  const { data, error } = await supabase.rpc('ticket_briefs', { ids });
  return new Map(error ? [] : ((data as TicketBrief[]) ?? []).map((b) => [b.ticket_id, b]));
}

export async function homeBriefs(): Promise<HomeBriefs | null> {
  const { data, error } = await supabase.rpc('home_briefs');
  return error ? null : (data as HomeBriefs | null);
}

export interface BriefSave { body: BriefBody; contact_name: string; contact_phone: string; call_time: string | null }
export async function saveBrief(shoot: string | null, grp: string | null, s: BriefSave): Promise<{ error: string | null; told: number }> {
  const { data, error } = await supabase.rpc('save_job_brief', { shoot, grp, body: s.body, contact_name: s.contact_name, contact_phone: s.contact_phone, call_time: s.call_time });
  return { error: briefError(error), told: (data as { told?: number } | null)?.told ?? 0 };
}

/** Opened: clears the "Brief updated" badge and its notification. Quiet on errors. */
export async function briefSeen(id: string): Promise<void> {
  await supabase.rpc('brief_seen', { brief: id });
}

export async function copyLastBrief(shoot: string | null, grp: string | null): Promise<{ body: BriefBody; contact_name: string | null; contact_phone: string | null; title: string; day: string | null } | null> {
  const { data, error } = await supabase.rpc('copy_last_brief', { shoot, grp });
  return error ? null : (data as never);
}

export async function listTemplates(): Promise<Template[] | null> {
  const { data, error } = await supabase.from('job_templates').select('id, type, client_kind, body, source, updated_at').order('type').order('client_kind');
  return error ? null : (data as Template[]);
}
export async function saveTemplate(id: string, body: BriefBody): Promise<string | null> {
  const { error } = await supabase.rpc('save_job_template', { tpl: id, body });
  return briefError(error);
}
export async function saveFinalizeBrief(fin: string, s: BriefSave): Promise<string | null> {
  const { error } = await supabase.rpc('save_finalize_brief', { fin, body: s.body, contact_name: s.contact_name, contact_phone: s.contact_phone });
  return briefError(error);
}

/** Price-book packages (owner reads price_book) for "Fill from package". Labels and includes only. */
export async function pricePackages(): Promise<{ key: string; label: string; includes: string }[]> {
  const { data, error } = await supabase.from('price_book').select('book').eq('id', 1).maybeSingle();
  if (error || !data) return [];
  const pk = ((data as { book: { packages?: Record<string, { label?: string; includes?: string }> } }).book.packages) ?? {};
  return Object.entries(pk).filter(([, v]) => v.includes).map(([key, v]) => ({ key, label: v.label ?? key, includes: v.includes! }));
}

/** The Shoot's Lead and its Notes (0051). null: no Lead on the shoot, not Zuhayr, or it didn't load. */
export async function leadNotes(shoot: string): Promise<LeadNotes | null> {
  const { data, error } = await supabase.rpc('lead_notes', { shoot });
  return error ? null : (data as LeadNotes | null);
}
