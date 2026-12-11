// The MEGA folder sorter's run (F19, 0037), the part with no network. It runs in GitHub
// Actions (scripts/mega-sorter/run.ts, .github/workflows/mega-sorter.yml), not in an Edge
// Function: megajs loads and decrypts the whole account tree at login, and Zuhayr's main
// 56 TB account is too big for the edge's 2 s CPU / 256 MB limits.
//
//   1. pending(): anything queued? No → return at once. No MEGA login, no run row.
//   2. One login, timed. Then runMegaFolders() (moves/renames, new folders, re-sorts).
//   3. One mega_runs row: ok / failed, login ms, total ms, memory MB, node count, the outcome.
//
// The MEGA email and password are never logged: every message goes through errorText()
// with both blanked out, and nothing here prints them.
import { type Deps, errorText, type MegaAccount, runMegaFolders } from './mega.ts';

export interface RunRow {
  ok: boolean; login_ms: number | null; total_ms: number; mem_mb: number | null; nodes: number | null;
  message: string; trigger: string;
}

export interface WorkerDeps {
  /** How many jobs / ops wait (mega_pending()). */
  pending(withDry: boolean): Promise<number>;
  /** The MEGA login (megajs). Only called when there is work and both secrets are set. */
  login(email: string, password: string): Promise<MegaAccount>;
  /** Database side of runMegaFolders (claim, save, ops ...); connect is filled in here. */
  folders: Omit<Deps, 'connect'>;
  saveRun(r: RunRow): Promise<void>;
  /** Clock and memory, passed in so the test controls them. */
  now(): number;
  memMb(): number | null;
  /** Console line for the Actions log. */
  print(line: string): void;
}

/** runMegaFolders' outcome says something failed ("MEGA login failed", "Could not open",
 *  "errors 2", "change errors 1"). */
export const failedText = (m: string) => /^MEGA login failed|^Could not open|\berrors [1-9]/.test(m);

/** Wall-clock budget for one run (the workflow's step timeout is 10 minutes). */
export const RUN_BUDGET_MS = 8 * 60_000;

export async function runWorker(w: WorkerDeps, env: { email?: string; password?: string; trigger?: string }): Promise<RunRow | null> {
  const t0 = w.now();
  const secrets = [env.email, env.password];
  const hasLogin = Boolean(env.email && env.password);
  const n = await w.pending(hasLogin);
  if (!n) { w.print('queue empty: nothing to do'); return null; }
  w.print(`${n} job(s) waiting`);

  let loginMs: number | null = null, nodes: number | null = null;
  const deps: Deps = {
    ...w.folders,
    timeLeft: () => RUN_BUDGET_MS - (w.now() - t0),
    async connect() {
      if (!hasLogin) return null; // dry run: logs what it would make
      const t = w.now();
      const acc = await w.login(env.email!, env.password!);
      loginMs = w.now() - t;
      nodes = Object.keys(acc.files ?? {}).length;
      w.print(`MEGA login ${Math.round(loginMs / 1000)} s, ${nodes} items`);
      return acc;
    },
  };
  let ok = true, message: string;
  try {
    message = await runMegaFolders(deps, secrets);
    ok = !failedText(message);
  } catch (e) {
    ok = false;
    message = errorText(e, secrets);
  }
  message = errorText(message, secrets);
  const row: RunRow = { ok, login_ms: loginMs, total_ms: w.now() - t0, mem_mb: w.memMb(), nodes, message, trigger: env.trigger ?? 'dispatch' };
  w.print(`${ok ? 'ok' : 'failed'}: ${message} (${Math.round(row.total_ms / 1000)} s, ${row.mem_mb ?? '?'} MB)`);
  await w.saveRun(row);
  return row;
}
