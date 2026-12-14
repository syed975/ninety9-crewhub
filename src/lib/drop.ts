// Data drops (0067, F55): Zuhayr pastes text and/or attaches files (photos, screenshots, PDF, CSV,
// .ics). Files go to the private Storage bucket `drops` (owner-only policies), each signed for 1 hour,
// then one remote_commands press kind 'drop' sends the text and the signed links to the Remote runner
// at once. The runner reads them and writes grey tickets back (source 'Drop'); Zuhayr confirms each.
import { supabase } from './supabase';
import { press, type Press } from './cockpit';

export const MAX_FILES = 10;
export const MAX_BYTES = 20 * 1024 * 1024; // the bucket's limit
const TEXT_MAX = 2000;                     // longer text goes along as a .txt file too
export const ACCEPT = 'image/*,application/pdf,text/csv,.csv,text/calendar,.ics,text/plain,.txt';

const safe = (n: string) => n.replace(/[^A-Za-z0-9 ._()-]+/g, '').trim().slice(0, 100) || 'file';
const day = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const rid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

/** Upload one file and sign it for an hour. */
async function put(folder: string, f: File | Blob, name: string, mime: string): Promise<{ name: string; signed_url: string; mime: string } | string> {
  const path = `${folder}/${safe(name)}`;
  const up = await supabase.storage.from('drops').upload(path, f, { contentType: mime || 'application/octet-stream', upsert: false });
  if (up.error) return `${name} didn't upload.`;
  const sg = await supabase.storage.from('drops').createSignedUrl(path, 3600);
  if (sg.error || !sg.data?.signedUrl) return `${name} didn't upload.`;
  return { name: safe(name), signed_url: sg.data.signedUrl, mime: mime || 'application/octet-stream' };
}

/** Problems with the picked files before anything uploads, or null. */
export function checkFiles(files: File[]): string | null {
  if (files.length > MAX_FILES) return `Up to ${MAX_FILES} files at a time.`;
  const big = files.find((f) => f.size > MAX_BYTES);
  return big ? `${big.name} is over 20 MB.` : null;
}

/** Upload, then press. Returns the press row or an error line. */
export async function sendDrop(text: string, files: File[], progress: (s: string) => void = () => {}): Promise<{ row: Partial<Press> & { id: string } } | { error: string }> {
  const t = text.trim();
  if (!t && !files.length) return { error: 'Paste something or attach a file.' };
  const bad = checkFiles(files);
  if (bad) return { error: bad };
  const folder = `${day()}/${rid()}`;
  const out: { name: string; signed_url: string; mime: string }[] = [];
  const all: [Blob, string, string][] = files.map((f) => [f, f.name, f.type]);
  if (t.length > TEXT_MAX) all.push([new Blob([t], { type: 'text/plain' }), 'pasted text.txt', 'text/plain']);
  if (all.length > MAX_FILES) return { error: `Up to ${MAX_FILES} files at a time.` };
  for (let i = 0; i < all.length; i++) {
    progress(`Uploading ${i + 1} of ${all.length}…`);
    const r = await put(folder, ...all[i]);
    if (typeof r === 'string') return { error: r };
    out.push(r);
  }
  progress('Sending…');
  return press('drop', 'runner', { text: t.length > TEXT_MAX ? t.slice(0, TEXT_MAX - 40) + '… (full text in pasted text.txt)' : t, files: out });
}
