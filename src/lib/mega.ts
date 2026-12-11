// MEGA footage folders (0035). The app only reads links and queues work; the folders are
// made on the server by the mega-folders Edge Function (never from the browser).
//   shoot_folder()        one shoot: crew on it get folder_url (and final_url once shared);
//                         owner/partner also get status, error and the final link
//   my_footage_folders()  crew Home: { shoot id: folder url } for their shoots around today
//   edit_folders()        edit board: shoot folder (send for review) and final link (approve)
//   mega_queue()          owner: "Make folders now"
//   mega_share_final()    owner: show the 04 Final link to the crew on the shoot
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
}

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
