// MEGA footage folders (0035), the live side: megajs login and the database calls that
// mega.ts needs. Used only by the mega-folders function (megajs stays out of notion-sync).
//
// Secrets (Supabase → Edge Functions → Secrets): MEGA_EMAIL, MEGA_PASSWORD. Zuhayr types them
// in himself. Option B (12/11): these are the free HELPER account's; Zuhayr's main account
// shares "Ninety9 Crew" with it (full access) and mega.ts finds it among the incoming shares. With either missing, the run is a dry run (mega.ts). Never log them.
//
// megajs 1.3.10 (pinned, released 2026-04-20). Under Deno it loads its browser build, which
// uses fetch and WebCrypto. One login per run: the account's whole file tree is loaded at
// login, so keep this account for crew folders only.
import { Storage } from 'npm:megajs@1.3.10';
import { admin, logSync } from './db.ts';
import { type Deps, type MegaAccount, type Op, type Result, runMegaFolders, type Todo } from './mega.ts';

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
    // Shoots (mega_claim + mega_clients) first, then edit-only tickets and tasks (mega_job_claim).
    async claim(withDry: boolean): Promise<Todo[]> {
      const { data, error } = await db.rpc('mega_claim', { lim: PER_RUN, with_dry: withDry });
      if (error) throw error;
      const shoots = (data ?? []) as Todo[];
      let out: Todo[] = shoots;
      if (shoots.length) {
        const { data: cl } = await db.rpc('mega_clients', { ids: shoots.map((t) => t.shoot_id) });
        const by = new Map(((cl ?? []) as { shoot_id: string; client: string | null }[]).map((c) => [c.shoot_id, c.client]));
        out = shoots.map((t) => ({ ...t, client: by.get(t.shoot_id) ?? null, type: 'shoot', store: 'shoot' }));
      }
      const room = PER_RUN - out.length;
      if (room > 0) {
        const { data: jobs } = await db.rpc('mega_job_claim', { lim: room, with_dry: withDry });
        // deno-lint-ignore no-explicit-any
        out = out.concat(((jobs ?? []) as any[]).map((j) => ({ shoot_id: j.id, day: j.day, label: j.label, kind: j.type, status: j.status,
          folder_handle: j.folder_handle, final_handle: j.final_handle, client: j.client, type: j.type, store: 'job' as const })));
      }
      return out;
    },
    async save(r: Result): Promise<void> {
      const now = new Date().toISOString();
      const table = r.store === 'job' ? 'job_storage' : 'shoot_storage';
      const key = r.store === 'job' ? 'id' : 'shoot_id';
      const row: Record<string, unknown> = { status: r.status, folder_name: r.folder_name, error: r.error ?? null, locked_until: null };
      if (r.status === 'made') Object.assign(row, { folder_handle: r.folder_handle, folder_url: r.folder_url, edits_handle: r.edits_handle, edits_url: r.edits_url, final_handle: r.final_handle, final_url: r.final_url, made_at: now, tries: 0 });
      if (r.status === 'error') {
        const { data } = await db.from(table).select('tries').eq(key, r.shoot_id).maybeSingle();
        row.tries = (data?.tries ?? 0) + 1;
      }
      const { error } = r.store === 'job'
        ? await db.from('job_storage').update(row).eq('id', r.shoot_id)
        : await db.from('shoot_storage').upsert({ ...row, shoot_id: r.shoot_id }, { onConflict: 'shoot_id' });
      if (error) throw error;
    },
    log: (ok, msg) => logSync('mega', ok, msg),
    async handleTaken(handle: string, id: string): Promise<boolean> {
      const [a, b] = await Promise.all([
        db.from('shoot_storage').select('shoot_id').eq('folder_handle', handle).neq('shoot_id', id).limit(1),
        db.from('job_storage').select('id').eq('folder_handle', handle).neq('id', id).limit(1),
      ]);
      return Boolean(a.data?.length || b.data?.length);
    },
    sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
    gap: GAP_MS,
    // Rename / Move to client from the app (0036): queued by mega_rename() / mega_move().
    async ops(): Promise<Op[]> {
      const { data, error } = await db.rpc('mega_ops');
      if (error) throw error;
      return (data ?? []) as Op[];
    },
    async saveOp(op: Op, folderName: string | null, err: string | null): Promise<void> {
      const row: Record<string, unknown> = { rename_to: null, move_to: null, error: err };
      if (folderName) row.folder_name = folderName;
      const { error } = op.store === 'job'
        ? await db.from('job_storage').update(row).eq('id', op.ref)
        : await db.from('shoot_storage').update(row).eq('shoot_id', op.ref);
      if (error) throw error;
    },
  };
}

export function runLive(): Promise<string> {
  return runMegaFolders(liveDeps(), [Deno.env.get('MEGA_EMAIL'), Deno.env.get('MEGA_PASSWORD')]);
}
