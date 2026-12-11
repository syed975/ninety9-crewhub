// MEGA footage folders (0035). The app only reads links and queues work; the folders are
// made on the server by the mega-folders Edge Function (never from the browser).
//   shoot_folder()        one shoot: crew on it get folder_url (and final_url once shared);
//                         owner/partner also get status, error and the final link
//   my_footage_folders()  crew Home: { shoot id: folder url } for their shoots around today
//   edit_folders()        edit board: shoot folder (send for review) and final link (approve)
//   mega_queue()          owner: "Make folders now"
//   mega_share_final()    owner: show the Delivery (client) link to the crew on the shoot
//   mega_rename()         owner: rename the shoot folder (queued; the function renames it in
//                         MEGA by its handle, so the links keep working)
//   mark_delivered()      crew: "Delivered" on an edit ticket (0037)
// Layout (0037, folder sorter): /Ninety9 Crew/Retainers/<Client>/<YYYY-MM>/<YYYY-MM-DD> <Job>/
// or /Ninety9 Crew/Marketplace jobs/<Client>/<YYYY-MM-DD> <Job>/, each with Raw (footage) and
// Delivery/{Photos, Video/Short form, Video/Long form, Graphics}. Made by the GitHub Actions
// worker (mega-sorter.yml), never the browser.
import { supabase } from './supabase';
import { deliveryPath, type Slot } from './delivery';

export const SUBFOLDERS = ['Raw', 'Delivery'];

// Which Delivery folder fits a ticket (delivery_slot(), 0037): the rules live in delivery.ts (unit tested).
export { SLOT_PATH, deliveryPath, type Slot } from './delivery';
export type StorageStatus = 'queued' | 'made' | 'error' | 'dry-run';
export interface ShootFolder {
  lead: boolean;
  folder_url: string | null;
  final_url: string | null;
  // owner / partner only
  status?: StorageStatus | null; error?: string | null; made_at?: string | null;
  folder_name?: string | null; final_shared?: boolean;
  /** A rename / move waiting for the function (0036). */
  rename_to?: string | null; move_to?: string | null;
  /** 03 Edits link (0036); since 0037 the Delivery folder. */
  edits_url?: string | null;
  /** Crew: when they tapped Done uploading on this shoot (0036). */
  uploaded_at?: string | null;
  /** Raw (footage) and Delivery links (0037). */
  raw_url?: string | null; delivery_url?: string | null;
  /** Owner / partner: 1 = old 01-04 layout waiting to be moved, 2 = sorted. */
  layout?: number;
}

/** ticket_links() (0036, 0037): crew get their own tickets' links; owner / partner also the path,
 *  status and where to queue a move (store + ref). */
export interface TicketFolder {
  ticket_id: string; folder_url: string | null; edits_url: string | null; final_url: string | null;
  folder_name: string | null; status: StorageStatus | null; error: string | null;
  store: 'shoot' | 'job' | null; ref: string | null; uploaded_at: string | null;
  /** 0037: Raw, Delivery and its subfolders; slot = the one that fits this ticket. */
  raw_url: string | null; delivery_url: string | null; photos_url: string | null; short_url: string | null;
  long_url: string | null; graphics_url: string | null; delivered_at: string | null; slot: Slot | null;
}

/** The Delivery link for this ticket: its own subfolder (the editor's pick wins, F22), else
 *  Delivery, else the job folder. */
export function deliveryLink(f: TicketFolder | undefined | null, pick: Slot | null = null): { url: string | null; label: string } {
  if (!f) return { url: null, label: 'Delivery' };
  const by: Record<Slot, string | null> = { photos: f.photos_url, short: f.short_url, long: f.long_url, graphics: f.graphics_url };
  const slot = pick ?? f.slot;
  const sub = slot ? by[slot] : null;
  if (sub) return { url: sub, label: deliveryPath(slot) };
  return { url: f.delivery_url ?? f.edits_url ?? f.folder_url, label: f.delivery_url ? 'Delivery' : 'the job folder' };
}

/** Crew: finished work is in Delivery (pick = the subfolder they chose, 0040). Returns the link
 *  Zuhayr got, or an error. Also used to deliver again after "Needs changes". */
export async function markDelivered(ticket: string, pick: Slot | null = null): Promise<[string | null, string | null]> {
  if (!navigator.onLine) return [OFFLINE, null];
  const { data, error } = await supabase.rpc('mark_delivered', { ticket, pick });
  if (!error) return [null, data as string];
  const m = /NOT_YOURS/.test(error.message) ? 'This job isn\'t yours.' : /NO_FOLDER/.test(error.message) ? 'The folder isn\'t made yet.'
    : /NOT_EDIT/.test(error.message) ? 'Use Done uploading for footage.' : 'That didn\'t go through. Try again.';
  return [m, null];
}

/** Owner: the MEGA sorter's last run (mega_runs, 0037). null when none yet or not the owner. */
export interface MegaRun { started_at: string; ok: boolean; login_ms: number | null; total_ms: number | null; mem_mb: number | null; nodes: number | null; message: string | null }
export async function megaLastRun(): Promise<MegaRun | null> {
  const { data, error } = await supabase.from('mega_runs').select('started_at, ok, login_ms, total_ms, mem_mb, nodes, message')
    .order('started_at', { ascending: false }).limit(1);
  return error || !data?.length ? null : (data[0] as MegaRun);
}
/** "MEGA last run: ok, 42s" */
export const runLine = (r: MegaRun) => `MEGA last run: ${r.ok ? 'ok' : 'failed'}, ${Math.round((r.total_ms ?? 0) / 1000)}s`;
export async function ticketFolders(ids: string[]): Promise<Map<string, TicketFolder>> {
  return (await ticketLinks(ids)) ?? new Map();
}
/** Same, but null when the call failed (offline, slow): then say the links didn't load,
 *  never "the folder is being made" (F22). */
export async function ticketLinks(ids: string[]): Promise<Map<string, TicketFolder> | null> {
  if (!ids.length) return new Map();
  const { data, error } = await supabase.rpc('ticket_links', { ids });
  return error ? null : new Map(((data as TicketFolder[]) ?? []).map((f) => [f.ticket_id, f]));
}

/** When the MEGA worker last ran (0040, time only, anyone signed in). null = never or failed. */
export async function lastRunAt(): Promise<string | null> {
  const { data, error } = await supabase.rpc('mega_last_run_at');
  return !error && typeof data === 'string' ? data : null;
}

export const OFFLINE = "You're offline. Try again when you have signal.";
export async function taskFolders(): Promise<Map<string, { folder_url: string | null; folder_name: string | null }>> {
  const { data, error } = await supabase.rpc('task_folders');
  return new Map((error ? [] : (data as { task_id: string; folder_url: string | null; folder_name: string | null }[]) ?? []).map((f) => [f.task_id, f]));
}

/** Crew: the files are in. A ticket part, or (shoot page) my shoot part on that shoot. */
export async function doneUploading(ticket: string | null, shoot: string | null = null): Promise<string | null> {
  if (!navigator.onLine) return OFFLINE;
  const { error } = await supabase.rpc('done_uploading', { ticket, shoot });
  return error ? (/NOT_YOURS/.test(error.message) ? 'This job isn\'t yours.' : 'That didn\'t go through. Try again.') : null;
}

/** Owner: move a folder (e.g. from _Inbox) to a client's folder, by handle on the server. */
export async function moveFolder(store: 'shoot' | 'job', ref: string, client: string): Promise<string | null> {
  return fail((await supabase.rpc('mega_move', { store, ref, client })).error);
}
export const inInbox = (name: string | null | undefined) => !!name && name.startsWith('_Inbox/');

/** "Ninety9 Crew / Retainers / IANT / 2026-12 / 2026-12-12 Jummah" from folder_name. */
export const folderPath = (name: string) => ['Ninety9 Crew', ...name.split('/')].join(' / ');
/** The shoot folder's own name (the last part), for the Rename box. */
export const folderLeaf = (name: string) => name.split('/').pop() ?? name;

/** Status words for the shoot page (owner / partner), plus the chip color. */
export function storageStatus(s: StorageStatus | null | undefined): { text: string; tone: 'ok' | 'wn' | 'dg' | 'in' } {
  switch (s) {
    case 'made': return { text: 'Made', tone: 'ok' };
    case 'queued': return { text: 'Queued', tone: 'wn' };
    case 'error': return { text: 'Error', tone: 'dg' };
    case 'dry-run': return { text: 'Dry run', tone: 'in' };
    default: return { text: 'Not made yet', tone: 'in' };
  }
}

const MSG: Record<string, string> = {
  OWNER_ONLY: 'Only Zuhayr can do this.',
  NOT_BOOKED: 'Folders are made for booked shoots only.',
  NO_DATE: 'Give the shoot a date first.',
  NOT_FOUND: 'That shoot is gone. Pull down to refresh.',
  NOT_MADE: 'The folder isn\'t made yet.',
  EMPTY_NAME: 'Type a name.',
};
function fail(error: { message: string } | null): string | null {
  if (!error) return null;
  const k = Object.keys(MSG).find((c) => error.message.includes(c));
  return k ? MSG[k] : error.message;
}

/** null when the caller isn't on the shoot, or the call failed. */
export async function shootFolder(id: string): Promise<ShootFolder | null> {
  const { data, error } = await supabase.rpc('shoot_folder', { shoot: id });
  return error ? null : (data as ShootFolder | null);
}

export async function queueFolders(id: string): Promise<string | null> {
  return fail((await supabase.rpc('mega_queue', { shoot: id })).error);
}

export async function shareFinal(id: string, on: boolean): Promise<string | null> {
  return fail((await supabase.rpc('mega_share_final', { shoot: id, on_off: on })).error);
}

/** Owner: rename the shoot's MEGA folder. Done on the server within a few minutes. */
export async function renameFolder(id: string, name: string): Promise<string | null> {
  return fail((await supabase.rpc('mega_rename', { shoot: id, new_name: name })).error);
}

/** { shoot id: folder url } for the caller's shoots from 2 days ago to tomorrow. {} on failure. */
export async function footageFolders(): Promise<Record<string, string>> {
  const { data, error } = await supabase.rpc('my_footage_folders');
  return error || !data ? {} : (data as Record<string, string>);
}

export interface EditFolder { edit_id: string; folder_url: string | null; final_url: string | null }
export async function editFolders(ids: string[]): Promise<EditFolder[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase.rpc('edit_folders', { ids });
  return error ? [] : (data as EditFolder[]) ?? [];
}
