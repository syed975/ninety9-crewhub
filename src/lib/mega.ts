// MEGA footage folders (0035). The app only reads links and queues work; the folders are
// made on the server by the mega-folders Edge Function (never from the browser).
//   shoot_folder()        one shoot: crew on it get folder_url (and final_url once shared);
//                         owner/partner also get status, error and the final link
//   my_footage_folders()  crew Home: { shoot id: folder url } for their shoots around today
//   edit_folders()        edit board: shoot folder (send for review) and final link (approve)
//   mega_queue()          owner: "Make folders now"
//   mega_share_final()    owner: show the 04 Final link to the crew on the shoot
//   mega_rename()         owner: rename the shoot folder (queued; the function renames it in
//                         MEGA by its handle, so the links keep working)
// Layout (0036): /Ninety9 Crew/<Client>/<YYYY-MM-DD> <Shoot>/01 Raw ... 04 Final.
import { supabase } from './supabase';

export const SUBFOLDERS = ['01 Raw', '02 Selects', '03 Edits', '04 Final'];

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
  /** 03 Edits link (0036): where editors upload. */
  edits_url?: string | null;
  /** Crew: when they tapped Done uploading on this shoot (0036). */
  uploaded_at?: string | null;
}

/** ticket_folders() (0036): crew get their own tickets' links; owner / partner also the path,
 *  status and where to queue a move (store + ref). */
export interface TicketFolder {
  ticket_id: string; folder_url: string | null; edits_url: string | null; final_url: string | null;
  folder_name: string | null; status: StorageStatus | null; error: string | null;
  store: 'shoot' | 'job' | null; ref: string | null; uploaded_at: string | null;
}
export async function ticketFolders(ids: string[]): Promise<Map<string, TicketFolder>> {
  if (!ids.length) return new Map();
  const { data, error } = await supabase.rpc('ticket_folders', { ids });
  return new Map((error ? [] : (data as TicketFolder[]) ?? []).map((f) => [f.ticket_id, f]));
}
export async function taskFolders(): Promise<Map<string, { folder_url: string | null; folder_name: string | null }>> {
  const { data, error } = await supabase.rpc('task_folders');
  return new Map((error ? [] : (data as { task_id: string; folder_url: string | null; folder_name: string | null }[]) ?? []).map((f) => [f.task_id, f]));
}

/** Crew: the files are in. A ticket part, or (shoot page) my shoot part on that shoot. */
export async function doneUploading(ticket: string | null, shoot: string | null = null): Promise<string | null> {
  const { error } = await supabase.rpc('done_uploading', { ticket, shoot });
  return error ? (/NOT_YOURS/.test(error.message) ? 'This job isn\'t yours.' : 'That didn\'t go through. Try again.') : null;
}

/** Owner: move a folder (e.g. from _Inbox) to a client's folder, by handle on the server. */
export async function moveFolder(store: 'shoot' | 'job', ref: string, client: string): Promise<string | null> {
  return fail((await supabase.rpc('mega_move', { store, ref, client })).error);
}
export const inInbox = (name: string | null | undefined) => !!name && name.startsWith('_Inbox/');

/** "Ninety9 Crew / IANT / 2026-12-12 Jummah" from folder_name ("IANT/2026-12-12 Jummah"). */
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
