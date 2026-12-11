// MEGA folders (0035), the 5-minute sync's step. mega_kick() counts shoots that need folders
// and, if any, starts the mega-folders function through pg_net (it runs on its own, so a slow
// MEGA login never holds up the Notion sync). No megajs here.
import { admin } from './db.ts';

export async function megaFolders(): Promise<string> {
  const { data, error } = await admin().rpc('mega_kick');
  if (error) throw error;
  return data ? `mega: ${data} shoot(s), mega-folders started` : 'mega: nothing to make';
}
