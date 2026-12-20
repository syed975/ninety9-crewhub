// MEGA folder sorter, the GitHub Actions worker (F19, 0037). Run by .github/workflows/mega-sorter.yml:
//   node --experimental-strip-types scripts/mega-sorter/run.ts --check   → prints pending=<n> (no npm needed)
//   node --experimental-strip-types scripts/mega-sorter/run.ts           → does the work (needs megajs installed here)
// Env: SUPABASE_ACCESS_TOKEN (Management API: finds the project's service key), REFS (one or
// more project refs, space separated), MEGA_EMAIL / MEGA_PASSWORD (GitHub secrets, typed in by
// Zuhayr), TRIGGER (dispatch / schedule / manual).
// The shared logic is supabase/functions/_shared/mega.ts + mega_worker.ts (Deno-tested). The
// database is reached with plain fetch (PostgREST), so --check runs before any npm install.
// Never prints the MEGA email, password or the service key (the key is masked in the log).
import { type MegaAccount, type Op, type Result, type Todo } from '../../supabase/functions/_shared/mega.ts';
import { runWorker, type RunRow } from '../../supabase/functions/_shared/mega_worker.ts';

const MGMT = 'https://api.supabase.com/v1/projects';
const PER_RUN = 25;     // jobs per run (Actions has minutes, not the edge's 150 s)
const GAP_MS = 500;     // pause between jobs, to stay well under MEGA's request limits

async function serviceKey(ref: string): Promise<string> {
  const res = await fetch(`${MGMT}/${ref}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}` } });
  if (!res.ok) throw new Error(`api-keys ${ref}: ${res.status}`);
  const keys = (await res.json()) as { name: string; api_key: string }[];
  const k = keys.find((x) => x.name === 'service_role')?.api_key;
  if (!k) throw new Error(`no service_role key for ${ref}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${k}`);
  return k;
}

/** Tiny PostgREST client: rpc, select, update, upsert. Throws on any error. */
function rest(ref: string, key: string) {
  const base = `https://${ref}.supabase.co/rest/v1`;
  const h = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, { ...init, headers: { ...h, ...(init.headers ?? {}) } });
    const text = await res.text();
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path.split('?')[0]}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  return {
    rpc: (fn: string, args: Record<string, unknown> = {}) => call(`/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) }),
    select: (table: string, q: string) => call(`/${table}?${q}`),
    update: (table: string, q: string, row: Record<string, unknown>) => call(`/${table}?${q}`, { method: 'PATCH', body: JSON.stringify(row), headers: { Prefer: 'return=minimal' } }),
    upsert: (table: string, onConflict: string, row: Record<string, unknown>) =>
      call(`/${table}?on_conflict=${onConflict}`, { method: 'POST', body: JSON.stringify(row), headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } }),
    insert: (table: string, row: Record<string, unknown>) => call(`/${table}`, { method: 'POST', body: JSON.stringify(row), headers: { Prefer: 'return=minimal' } }),
  };
}
type Rest = ReturnType<typeof rest>;

async function megaLogin(email: string, password: string): Promise<MegaAccount> {
  // Loaded only when there is work (after npm install in the workflow).
  const { Storage } = await import('megajs');
  // keepalive false: no long-poll left open after the run.
  const s = await new Storage({ email, password, keepalive: false }).ready;
  return s as unknown as MegaAccount;
}

function folders(db: Rest) {
  return {
    // Shoots first, then edit-only tickets and tasks.
    async claim(withDry: boolean): Promise<Todo[]> {
      const shoots = ((await db.rpc('mega_sort_claim', { lim: PER_RUN, with_dry: withDry })) ?? []) as Todo[];
      let out: Todo[] = shoots.map((t) => ({ ...t, type: 'shoot' as const, store: 'shoot' as const }));
      const room = PER_RUN - out.length;
      if (room > 0) {
        // deno-lint-ignore no-explicit-any
        const jobs = ((await db.rpc('mega_sort_job_claim', { lim: room, with_dry: withDry })) ?? []) as any[];
        out = out.concat(jobs.map((j) => ({ shoot_id: j.id, day: j.day, label: j.label, kind: j.type, status: j.status,
          folder_handle: j.folder_handle, final_handle: j.final_handle, client: j.client, client_kind: j.client_kind,
          type: j.type, store: 'job' as const, relayout: j.relayout })));
      }
      return out;
    },
    async save(r: Result): Promise<void> {
      const job = r.store === 'job';
      const table = job ? 'job_storage' : 'shoot_storage';
      const key = job ? 'id' : 'shoot_id';
      const row: Record<string, unknown> = { status: r.status, folder_name: r.folder_name, error: r.error ?? null, locked_until: null };
      if (r.status === 'made' && r.folder_url) {
        Object.assign(row, {
          folder_handle: r.folder_handle, folder_url: r.folder_url, raw_handle: r.raw_handle, raw_url: r.raw_url,
          delivery_handle: r.delivery_handle, delivery_url: r.delivery_url, photos_url: r.photos_url, short_url: r.short_url,
          long_url: r.long_url, graphics_url: r.graphics_url, edits_handle: r.edits_handle, edits_url: r.edits_url,
          final_handle: r.final_handle, final_url: r.final_url, made_at: new Date().toISOString(), tries: 0, layout: 2,
        });
      }
      if (r.status === 'error') {
        const cur = await db.select(table, `select=tries&${key}=eq.${r.shoot_id}`);
        row.tries = (cur?.[0]?.tries ?? 0) + 1;
      }
      if (job) await db.update('job_storage', `id=eq.${r.shoot_id}`, row);
      else await db.upsert('shoot_storage', 'shoot_id', { ...row, shoot_id: r.shoot_id });
    },
    async log(ok: boolean, msg: string): Promise<void> {
      try { await db.insert('sync_log', { source: 'mega', ok, message: msg.slice(0, 2000) }); } catch { /* never breaks a run */ }
    },
    async handleTaken(handle: string, id: string): Promise<boolean> {
      const [a, b] = await Promise.all([
        db.select('shoot_storage', `select=shoot_id&folder_handle=eq.${encodeURIComponent(handle)}&shoot_id=neq.${id}&limit=1`),
        db.select('job_storage', `select=id&folder_handle=eq.${encodeURIComponent(handle)}&id=neq.${id}&limit=1`),
      ]);
      return Boolean(a?.length || b?.length);
    },
    sleep: (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)),
    gap: GAP_MS,
    async saveTop(handle: string): Promise<void> {
      await db.upsert('app_config', 'key', { key: 'mega_top_handle', value: handle, updated_at: new Date().toISOString() });
    },
    async ops(): Promise<Op[]> { return ((await db.rpc('mega_sort_ops')) ?? []) as Op[]; },
    async saveOp(op: Op, folderName: string | null, err: string | null): Promise<void> {
      const row: Record<string, unknown> = { rename_to: null, move_to: null, error: err };
      if (folderName) row.folder_name = folderName;
      // A move from _Inbox sticks: later re-sorts use this client.
      if (folderName && op.move_to) row.client_override = op.move_to;
      if (op.store === 'job') await db.update('job_storage', `id=eq.${op.ref}`, row);
      else await db.update('shoot_storage', `shoot_id=eq.${op.ref}`, row);
    },
  };
}

async function main(): Promise<void> {
  const refs = (process.env.REFS ?? '').split(/\s+/).filter((r) => /^[a-z0-9]{10,40}$/.test(r));
  if (!refs.length) throw new Error('REFS is empty');
  if (!process.env.SUPABASE_ACCESS_TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN is not set');
  const check = process.argv.includes('--check');
  const email = process.env.MEGA_EMAIL || undefined, password = process.env.MEGA_PASSWORD || undefined;
  let total = 0;
  for (const ref of refs) {
    const db = rest(ref, await serviceKey(ref));
    if (check) {
      const n = Number(await db.rpc('mega_pending', { with_dry: Boolean(email && password) })) || 0;
      console.log(`${ref}: ${n} waiting`);
      // Nothing waiting is a healthy check: mark MEGA as synced so the sync dot doesn't call it
      // "behind" after quiet days (the worker only runs, and only logs, when files are waiting).
      if (n === 0) {
        const now = new Date().toISOString();
        try { await db.update('sync_state', 'source=eq.mega', { last_synced: now, last_error: null, updated_at: now }); } catch { /* never breaks a check */ }
      }
      total += n;
      continue;
    }
    await runWorker({
      pending: async (withDry) => Number(await db.rpc('mega_pending', { with_dry: withDry })) || 0,
      login: megaLogin,
      folders: folders(db),
      saveRun: async (r: RunRow) => { await db.insert('mega_runs', { ...r }); },
      now: () => Date.now(),
      memMb: () => Math.round(process.memoryUsage().rss / 1048576),
      print: (l) => console.log(`${ref}: ${l}`),
    }, { email, password, trigger: process.env.TRIGGER || 'dispatch' });
  }
  if (check && process.env.GITHUB_OUTPUT) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(process.env.GITHUB_OUTPUT, `pending=${total}\n`);
  }
}

main().catch((e) => {
  // Only the message, with the MEGA secrets blanked (errorText rule).
  let m = String((e as Error)?.message ?? e);
  for (const s of [process.env.MEGA_EMAIL, process.env.MEGA_PASSWORD]) if (s) m = m.split(s).join('***');
  console.error(m.slice(0, 300));
  process.exit(1);
});
