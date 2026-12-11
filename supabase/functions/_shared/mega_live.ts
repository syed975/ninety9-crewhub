// MEGA footage folders (0035), the live side: megajs login and the database calls that
// mega.ts needs. Used only by the mega-folders function (megajs stays out of notion-sync).
//
// Secrets (Supabase → Edge Functions → Secrets): MEGA_EMAIL, MEGA_PASSWORD. Zuhayr types them
// in himself. With either missing, the run is a dry run (mega.ts). Never log them.
//
// megajs 1.3.10 (pinned, released 2026-04-20). Under Deno it loads its browser build, which
// uses fetch and WebCrypto. One login per run: the account's whole file tree is loaded at
// login, so keep this account for crew folders only.
import { Storage } from 'npm:megajs@1.3.10';
import { admin, logSync } from './db.ts';
import { type Deps, type MegaAccount, type Rename, type Result, runMegaFolders, type Todo } from './mega.ts';

const PER_RUN = 8;      // shoots per run (the function has about 150 s of wall time)
const GAP_MS = 800;     // pause between shoots, to stay well under MEGA's request limits

async function connect(): Promise<MegaAccount | null> {
  const email = Deno.env.get('MEGA_EMAIL'), password = Deno.env.get('MEGA_PASSWORD');
  if (!email || !password) return null;
  // keepalive false: no long-poll left open after the run.
  const s = await new Storage({ email, password, keepalive: false }).ready;
  return s as unknown as MegaAccount;
}

export function liveDeps(): Deps {
  const db = admin();
  return {
    connect,
    async claim(withDry: boolean): Promise<Todo[]> {
      const { data, error } = await db.rpc('mega_claim', { lim: PER_RUN, with_dry: withDry });
      if (error) throw error;
      const list = (data ?? []) as Todo[];
      if (!list.length) return list;
      // Client folder names (0036). Until 0036 has run, everything goes under "No client".
      const { data: cl } = await db.rpc('mega_clients', { ids: list.map((t) => t.shoot_id) });
      const by = new Map(((cl ?? []) as { shoot_id: string; client: string }[]).map((c) => [c.shoot_id, c.client]));
      return list.map((t) => ({ ...t, client: by.get(t.shoot_id) ?? null }));
    },
    async save(r: Result): Promise<void> {
      const now = new Date().toISOString();
      const row: Record<string, unknown> = { shoot_id: r.shoot_id, status: r.status, folder_name: r.folder_name, error: r.error ?? null, locked_until: null };
      if (r.status === 'made') Object.assign(row, { folder_handle: r.folder_handle, folder_url: r.folder_url, final_handle: r.final_handle, final_url: r.final_url, made_at: now, tries: 0 });
      if (r.status === 'error') {
        const { data } = await db.from('shoot_storage').select('tries').eq('shoot_id', r.shoot_id).maybeSingle();
        row.tries = (data?.tries ?? 0) + 1;
      }
      const { error } = await db.from('shoot_storage').upsert(row, { onConflict: 'shoot_id' });
      if (error) throw error;
    },
    log: (ok, msg) => logSync('mega', ok, msg),
    async handleTaken(handle: string, shootId: string): Promise<boolean> {
      const { data } = await db.from('shoot_storage').select('shoot_id').eq('folder_handle', handle).neq('shoot_id', shootId).limit(1);
      return Boolean(data?.length);
    },
    sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
    gap: GAP_MS,
    // "Rename folder" from the app (0036): mega_rename() queues, this does it by handle.
    async renames(): Promise<Rename[]> {
      const { data, error } = await db.rpc('mega_renames');
      if (error) throw error;
      return (data ?? []) as Rename[];
    },
    async saveRename(shootId: string, folderName: string | null, err: string | null): Promise<void> {
      const row: Record<string, unknown> = { rename_to: null, error: err };
      if (folderName) row.folder_name = folderName;
      const { error } = await db.from('shoot_storage').update(row).eq('shoot_id', shootId);
      if (error) throw error;
    },
  };
}

export function runLive(): Promise<string> {
  return runMegaFolders(liveDeps(), [Deno.env.get('MEGA_EMAIL'), Deno.env.get('MEGA_PASSWORD')]);
}
