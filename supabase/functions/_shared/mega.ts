// MEGA folders (0035, 0036), the part with no network: folder names, making the folders,
// renames and moves, and the run over every job. megajs and the database are passed in
// (mega_live.ts), so the unit test (mega_test.ts) runs this with a fake MEGA account.
//
// Every job has a place (F18, 12/11). Sortable: ISO date first, subfolders 01-04, the exact
// client name.
//   shoot            /Ninety9 Crew/<Client>/<YYYY-MM-DD> <Shoot>/01 Raw, 02 Selects, 03 Edits, 04 Final
//   edit, no shoot   /Ninety9 Crew/<Client>/<YYYY-MM-DD> <Project> - Edit/03 Edits, 04 Final
//   crew task        /Ninety9 Crew/_Tasks/<YYYY-MM-DD> <title>/
//   no client        /Ninety9 Crew/_Inbox/...  (Zuhayr moves it with "Move to client")
// Private clients (Thumbtack etc.) go under "Private clients" with the public title, since
// crew see these names in the shared folder. Links: the job folder (team view), 03 Edits (the
// editor's upload place) and 04 Final (client delivery). Export links are view only: crew
// upload through the shared "Ninety9 Crew" folder in their own MEGA app.
//
// Account (option B): Zuhayr's main MEGA owns "Ninety9 Crew" and shares it, full access, with
// a free helper account; the function logs in only as the helper and finds the folder among
// its incoming shares (or, option A, in its own Cloud Drive). If the helper can't write there,
// every job says "Helper can't write to the shared folder" (README, "MEGA folders").
//
// Links follow the node, not the path: the folder's handle is kept and reused every run, and
// MEGA export links point at the node. A folder renamed or moved inside MEGA keeps its links,
// and no new folder is made. Rename and Move to client from the app go through runOps() here.

export const TOP = 'Ninety9 Crew';
export const SUBFOLDERS = ['01 Raw', '02 Selects', '03 Edits', '04 Final'] as const;
export const EDIT_SUBFOLDERS = ['03 Edits', '04 Final'] as const;
export const EDITS = '03 Edits';
export const FINAL = '04 Final';
export const MAX_NAME = 120;
export const INBOX = '_Inbox';
export const TASKS = '_Tasks';
export const SHARE_READONLY = "Helper can't write to the shared folder";

/** The bits of a megajs MutableFile we use. */
export interface MegaNode {
  nodeId?: string;
  name: string | null;
  directory: boolean;
  children?: MegaNode[];
  parent?: MegaNode;
  mkdir(name: string): Promise<MegaNode>;
  link(opts?: { noKey?: boolean }): Promise<string>;
  rename?(name: string): Promise<unknown>;
  moveTo?(target: MegaNode): Promise<unknown>;
}
/** The bits of a megajs Storage we use (after login). */
export interface MegaAccount {
  root: MegaNode;
  files: Record<string, MegaNode>;
  close(): Promise<void> | void;
}

/** One job from mega_claim() (shoots) or mega_job_claim() (edit-only tickets, tasks).
 *  shoot_id is the row key: the shoot id, or the job_storage id when store is 'job'. */
export interface Todo {
  shoot_id: string; day: string; label: string; kind: string; status: string;
  folder_handle: string | null; final_handle: string | null;
  /** Client folder name. null / missing: _Inbox. */
  client?: string | null;
  /** shoot (default), edit (no shoot) or task. */
  type?: 'shoot' | 'edit' | 'task';
  store?: 'shoot' | 'job';
}
/** A rename or move Zuhayr queued in the app (mega_ops(), 0036). */
export interface Op { store: 'shoot' | 'job'; ref: string; folder_handle: string; rename_to: string | null; move_to: string | null }
/** What gets written back to shoot_storage / job_storage. */
export interface Result {
  shoot_id: string; store?: 'shoot' | 'job'; status: 'made' | 'error' | 'dry-run'; folder_name: string;
  folder_handle?: string | null; folder_url?: string | null; edits_handle?: string | null; edits_url?: string | null;
  final_handle?: string | null; final_url?: string | null;
  error?: string | null;
}

export interface Deps {
  /** Work list (locked for this run). withDry: secrets are set, so dry-run rows count too. */
  claim(withDry: boolean): Promise<Todo[]>;
  save(r: Result): Promise<void>;
  log(ok: boolean, msg: string): Promise<void>;
  /** Log in once. null = no secrets: dry run. */
  connect(): Promise<MegaAccount | null>;
  /** True when this folder handle already belongs to another job (two jobs, same name). */
  handleTaken(handle: string, shootId: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** Renames and moves waiting (only asked when logged in). */
  ops?(): Promise<Op[]>;
  /** An op's outcome: the new path under TOP, or an error. */
  saveOp?(op: Op, folderName: string | null, error: string | null): Promise<void>;
  /** Pause between jobs, ms. */
  gap?: number;
}

/** Text safe for one MEGA folder name: no slashes or other path / OS-reserved characters,
 *  no control characters, single spaces, no leading/trailing dots or spaces. */
export function clean(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.]+$/g, '')
    .trim();
}

/** "<YYYY-MM-DD> <label>[suffix]", at most MAX_NAME characters. The date and suffix always stay. */
export function folderName(day: string, label: string, suffix = ''): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : 'no-date';
  const l = clean(label).slice(0, MAX_NAME - d.length - 1 - suffix.length).trim() || 'Job';
  return `${d} ${l}${suffix}`;
}

/** The client folder: the exact client name, cleaned, at most 60 characters; _Inbox if none. */
export function clientFolder(client: string | null | undefined): string {
  return clean(client ?? '').slice(0, 60).trim() || INBOX;
}

/** Where a job goes under TOP: [parent folder, job folder name, subfolders]. */
export function placeOf(t: Pick<Todo, 'day' | 'label' | 'client' | 'type'>): [string, string, readonly string[]] {
  if (t.type === 'task') return [TASKS, folderName(t.day, t.label), []];
  if (t.type === 'edit') return [clientFolder(t.client), folderName(t.day, t.label, ' - Edit'), EDIT_SUBFOLDERS];
  return [clientFolder(t.client), folderName(t.day, t.label), SUBFOLDERS];
}

/** What the app shows and stores: "<Client>/<YYYY-MM-DD> <Job>" (under /Ninety9 Crew). */
export const folderPath = (t: Pick<Todo, 'day' | 'label' | 'client' | 'type'>) => { const [p, n] = placeOf(t); return `${p}/${n}`; };

const isDir = (n: MegaNode, name: string) => n.directory && n.name === name;

/** The child folder with this name, or a new one. Never makes a second folder with the same name. */
export async function ensureDir(parent: MegaNode, name: string): Promise<MegaNode> {
  return parent.children?.find((c) => isDir(c, name)) ?? await parent.mkdir(name);
}

/** "Ninety9 Crew": in the account's own Cloud Drive (option A), else an incoming share with
 *  that name (option B: shared by Zuhayr's main account; a share root has no parent in this
 *  account's tree). Made in the Cloud Drive when it is in neither. */
export function findTop(acc: MegaAccount): { node: MegaNode | null; shared: boolean } {
  const own = acc.root.children?.find((c) => isDir(c, TOP));
  if (own) return { node: own, shared: false };
  const share = Object.values(acc.files).find((n) => isDir(n, TOP) && !n.parent && n !== acc.root);
  return share ? { node: share, shared: true } : { node: null, shared: false };
}

/** MEGA busy / rate limit / network: worth another try. */
export function retryable(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e);
  return /EAGAIN|ERATELIMIT|\(-3\)|\(-4\)|rate.?limit|timed? ?out|network|fetch failed|ECONNRESET|\b50[234]\b/i.test(m);
}
/** No write access (a read-only share). */
export const accessDenied = (e: unknown) => /EACCESS|\(-11\)|access (violation|denied)/i.test(String((e as Error)?.message ?? e));

/** Run fn, retrying busy / rate-limit errors 3 times (1s, 2s, 4s). */
export async function withRetry<T>(fn: () => Promise<T>, sleep: Deps['sleep'], tries = 4): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (i >= tries - 1 || !retryable(e)) throw e;
      await sleep(1000 * 2 ** i);
    }
  }
}

/** One job's folders and links. Reuses the saved handle, then a folder with the same name. */
export async function makeShoot(acc: MegaAccount, top: MegaNode, t: Todo, deps: Deps): Promise<Result> {
  const [parentName, base, subs] = placeOf(t);
  const r = <T>(fn: () => Promise<T>) => withRetry(fn, deps.sleep);
  // The saved handle wins, wherever the folder is now and whatever it's called (renamed or
  // moved inside MEGA): same node, same links.
  let job: MegaNode | undefined = t.folder_handle ? acc.files[t.folder_handle] : undefined;
  if (job && !job.directory) job = undefined;
  let name = job?.name ?? base;
  let parent = job?.parent && job.parent !== top ? job.parent.name ?? parentName : parentName;
  if (!job) {
    const p = await r(() => ensureDir(top, parentName));
    // Same name already used by another job in this folder (same day and title): add " (2)", " (3)" ...
    for (let n = 2; n < 20; n++) {
      const found = p.children?.find((c) => isDir(c, name));
      if (!found?.nodeId || !(await deps.handleTaken(found.nodeId, t.shoot_id))) break;
      name = `${base} (${n})`;
    }
    job = await r(() => ensureDir(p, name));
    parent = p.name ?? parentName;
  }
  const made: Record<string, MegaNode> = {};
  for (const sub of subs) made[sub] = await r(() => ensureDir(job!, sub));
  const folder_url = await r(() => job!.link());
  const edits_url = made[EDITS] ? await r(() => made[EDITS].link()) : null;
  const final_url = made[FINAL] ? await r(() => made[FINAL].link()) : null;
  return {
    shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'made', folder_name: `${parent}/${name}`,
    folder_handle: job.nodeId ?? null, folder_url,
    edits_handle: made[EDITS]?.nodeId ?? null, edits_url,
    final_handle: made[FINAL]?.nodeId ?? null, final_url, error: null,
  };
}

/** Error text for the app: short, and never the account email or password. */
export function errorText(e: unknown, secrets: (string | undefined)[] = []): string {
  let m = String((e as Error)?.message ?? e) || 'Unknown error';
  for (const s of secrets) if (s) m = m.split(s).join('***');
  return m.replace(/\s+/g, ' ').slice(0, 300);
}
/** Inside a share, an access error means the helper only has read access: say so plainly. */
const jobError = (e: unknown, shared: boolean, secrets: (string | undefined)[]) =>
  shared && accessDenied(e) ? `${SHARE_READONLY} (${errorText(e, secrets).slice(0, 120)})` : errorText(e, secrets);

/** Everything one run does. One job failing never stops the rest. */
export async function runMegaFolders(deps: Deps, secrets: (string | undefined)[] = []): Promise<string> {
  let acc: MegaAccount | null = null;
  let loginError: string | null = null;
  try { acc = await deps.connect(); }
  catch (e) { loginError = 'MEGA login failed: ' + errorText(e, secrets); }

  // Renames and moves from the app first (needs a login; they wait through a dry run).
  let opsOut = '';
  if (acc && deps.ops) {
    const list = await deps.ops();
    if (list.length) opsOut = await runOps(acc, list, deps, secrets);
  }

  const todo = await deps.claim(acc !== null);
  if (!todo.length) {
    await acc?.close();
    if (loginError) await deps.log(false, loginError);
    return loginError ?? (opsOut || 'nothing to make');
  }

  // No secrets: say what would be made, write nothing to MEGA.
  if (!acc && !loginError) {
    for (const t of todo) {
      const [, , subs] = placeOf(t);
      await deps.log(true, `dry run: would make /${TOP}/${folderPath(t)}/{${subs.join(', ')}} and its links`);
      await deps.save({ shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'dry-run', folder_name: folderPath(t), error: null });
    }
    return `dry run: ${todo.length} job(s)`;
  }
  if (!acc) {
    for (const t of todo) await deps.save({ shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'error', folder_name: folderPath(t), error: loginError });
    await deps.log(false, loginError!);
    return loginError!;
  }

  let made = 0, failed = 0;
  try {
    const found = findTop(acc);
    let top: MegaNode;
    try { top = found.node ?? await withRetry(() => ensureDir(acc!.root, TOP), deps.sleep); }
    catch (e) {
      const msg = `Could not open /${TOP}: ` + errorText(e, secrets);
      for (const t of todo) await deps.save({ shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'error', folder_name: folderPath(t), error: msg });
      await deps.log(false, msg);
      return msg;
    }
    for (const [i, t] of todo.entries()) {
      if (i && deps.gap) await deps.sleep(deps.gap);
      try {
        await deps.save(await makeShoot(acc, top, t, deps));
        made++;
      } catch (e) {
        failed++;
        const msg = jobError(e, found.shared, secrets);
        await deps.save({ shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'error', folder_name: folderPath(t), error: msg });
        await deps.log(false, `${t.store ?? 'shoot'} ${t.shoot_id}: ${msg}`);
      }
    }
  } finally {
    await acc.close();
  }
  const out = `made ${made}, errors ${failed}` + (opsOut ? `; ${opsOut}` : '');
  await deps.log(failed === 0, out);
  return out;
}

/** Renames and moves, each by the folder's handle. The links don't change (same node). One
 *  failing never stops the rest; a folder that's gone from MEGA says so in the app. */
export async function runOps(acc: MegaAccount, list: Op[], deps: Deps, secrets: (string | undefined)[] = []): Promise<string> {
  const found = findTop(acc);
  let ok = 0, bad = 0;
  for (const op of list) {
    const node = acc.files[op.folder_handle];
    try {
      if (!node || !node.directory) throw new Error('The folder is not in MEGA anymore. Use Make folders now.');
      if (op.move_to) {
        const top = found.node ?? acc.root.children?.find((c) => isDir(c, TOP));
        if (!top) throw new Error(`/${TOP} is not in this MEGA account.`);
        const target = await withRetry(() => ensureDir(top, clientFolder(op.move_to)), deps.sleep);
        if (node.parent !== target) {
          if (!node.moveTo) throw new Error('Move is not available.');
          await withRetry(() => node.moveTo!(target), deps.sleep);
          node.parent?.children?.splice(node.parent.children.indexOf(node), 1);
          node.parent = target; target.children?.push(node);
        }
      }
      if (op.rename_to) {
        const name = clean(op.rename_to).slice(0, MAX_NAME);
        if (!name) throw new Error('Empty name.');
        if (!node.rename) throw new Error('Rename is not available.');
        if (node.name !== name) await withRetry(() => node.rename!(name), deps.sleep);
        node.name = name;
      }
      const parent = node.parent?.name;
      await deps.saveOp?.(op, parent && parent !== TOP ? `${parent}/${node.name}` : node.name ?? '', null);
      ok++;
    } catch (e) {
      bad++;
      const msg = jobError(e, found.shared, secrets);
      await deps.saveOp?.(op, null, msg);
      await deps.log(false, `${op.move_to ? 'move' : 'rename'} ${op.store} ${op.ref}: ${msg}`);
    }
  }
  return `changed ${ok}` + (bad ? `, change errors ${bad}` : '');
}
