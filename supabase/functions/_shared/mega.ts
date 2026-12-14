// MEGA folders (0035, 0036, 0037), the part with no network: folder paths, making the
// folders, moving old-layout folders, renames and moves, and the run over every job. megajs
// and the database are passed in (scripts/mega-sorter/run.ts, the GitHub Actions worker), so
// the unit tests (mega_test.ts, mega_sorter_test.ts) run this with a fake MEGA account.
// Plain TypeScript with no Deno or Node APIs: Deno tests it, Node runs it (--experimental-strip-types).
//
// Layout (F19 folder sorter, 12/11), under /Ninety9 Crew:
//   retainer client      Retainers/<Client>/<YYYY-MM>/<YYYY-MM-DD> <Job>/
//   marketplace client   Marketplace jobs/<Client>/<YYYY-MM-DD> <Job>/
//   no client            _Inbox/<YYYY-MM-DD> <Job>/          (Zuhayr: "Move to client")
//   crew task            _Tasks/<YYYY-MM-DD> <title>/        (no subfolders)
// Inside every job folder: Raw (flat, footage) and Delivery/{Photos, Video/Short form,
// Video/Long form, Graphics}. Edit-only tickets with no shoot get their own job folder with the
// same tree; edit tickets on a shoot use the shoot's folder. Private clients use the real
// client name: only Zuhayr and the crew on the job get links.
//
// Account: Zuhayr's main MEGA (12/11 decision). "Ninety9 Crew" is in its own Cloud Drive.
// The F18 helper path (Ninety9 Crew shared into a helper account) still works: findTop()
// looks in the own drive first, then the incoming shares.
//
// Links follow the node, not the path: the folder's handle is kept and reused every run, and
// MEGA export links point at the node. A folder renamed or moved inside MEGA keeps its links,
// and no new folder is made. Old F17/F18 folders (01 Raw ... 04 Final) are moved by handle into
// the new path once (relayout); their old subfolders stay where they are, nothing is deleted.
// Nothing outside /Ninety9 Crew is ever moved.

export const TOP = 'Ninety9 Crew';
/** In-MEGA folder address (works for anyone the folder is shared with; never public). */
export const fmLink = (n: { nodeId?: string } | undefined | null): string | null => (n?.nodeId ? `https://mega.nz/fm/${n.nodeId}` : null);
export const RETAINERS = 'Retainers';
export const MARKETPLACE = 'Marketplace jobs';
export const MAX_NAME = 120;
export const INBOX = '_Inbox';
export const TASKS = '_Tasks';
export const SHARE_READONLY = "Helper can't write to the shared folder";

/** Where finished work goes, by ticket (deliverySlot). null = Delivery itself. */
export type Slot = 'photos' | 'short' | 'long' | 'graphics';
export type ClientKind = 'retainer' | 'marketplace';
/** The tree inside every job folder, parents first. */
export const RAW = 'Raw';
export const DELIVERY = 'Delivery';
export const SLOT_PATH: Record<Slot, string> = {
  photos: 'Delivery/Photos', short: 'Delivery/Video/Short form', long: 'Delivery/Video/Long form', graphics: 'Delivery/Graphics',
};
export const TREE = ['Raw', 'Delivery', 'Delivery/Photos', 'Delivery/Video', 'Delivery/Video/Short form', 'Delivery/Video/Long form', 'Delivery/Graphics'] as const;
/** Old F17/F18 names, kept for reference (those folders are left in place). */
export const OLD_SUBFOLDERS = ['01 Raw', '02 Selects', '03 Edits', '04 Final'] as const;

/** The bits of a megajs MutableFile we use. No delete: the sorter never deletes. */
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
  /** retainer (default) or marketplace. */
  client_kind?: ClientKind | null;
  /** shoot (default), edit (no shoot) or task. */
  type?: 'shoot' | 'edit' | 'task';
  store?: 'shoot' | 'job';
  /** A made folder still in the old layout: move it (by handle) into the new path. */
  relayout?: boolean;
}
/** A rename or move Zuhayr queued in the app (mega_ops(), 0036/0037). */
export interface Op {
  store: 'shoot' | 'job'; ref: string; folder_handle: string; rename_to: string | null; move_to: string | null;
  day?: string | null; move_kind?: ClientKind | null; type?: 'shoot' | 'edit' | 'task';
}
/** What gets written back to shoot_storage / job_storage. */
export interface Result {
  shoot_id: string; store?: 'shoot' | 'job'; status: 'made' | 'error' | 'dry-run'; folder_name: string;
  folder_handle?: string | null; folder_url?: string | null;
  raw_handle?: string | null; raw_url?: string | null;
  delivery_handle?: string | null; delivery_url?: string | null;
  photos_url?: string | null; short_url?: string | null; long_url?: string | null; graphics_url?: string | null;
  /** Kept for the F17/F18 readers: both now point at Delivery. */
  edits_handle?: string | null; edits_url?: string | null;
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
  /** Save the Ninety9 Crew top folder's handle (app_config mega_top_handle, 0049): the app's
   *  "Open Ninety9 Crew in MEGA" link. Only called when it was found. */
  saveTop?(handle: string): Promise<void>;
  /** Milliseconds left in this run; jobs stop (and wait for the next run) under 20 s. */
  timeLeft?(): number;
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

/** "YYYY-MM" for the retainer month folder. */
export const monthOf = (day: string) => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? day.slice(0, 7) : 'no-date');

/** The client folder: the exact client name, cleaned, at most 60 characters; _Inbox if none. */
export function clientFolder(client: string | null | undefined): string {
  return clean(client ?? '').slice(0, 60).trim() || INBOX;
}

/** Where a job goes under TOP: [parent folders, job folder name, tree inside]. */
export function placeOf(t: Pick<Todo, 'day' | 'label' | 'client' | 'type' | 'client_kind'>): [string[], string, readonly string[]] {
  const name = folderName(t.day, t.label);
  if (t.type === 'task') return [[TASKS], name, []];
  const c = clientFolder(t.client);
  if (c === INBOX) return [[INBOX], name, TREE];
  if (t.client_kind === 'marketplace') return [[MARKETPLACE, c], name, TREE];
  return [[RETAINERS, c, monthOf(t.day)], name, TREE];
}

/** What the app shows and stores: the path under /Ninety9 Crew, e.g. "Retainers/IANT/2026-12/2026-12-12 Jummah". */
export const folderPath = (t: Pick<Todo, 'day' | 'label' | 'client' | 'type' | 'client_kind'>) => { const [p, n] = placeOf(t); return [...p, n].join('/'); };

/** Which Delivery folder fits a ticket. Same rule as delivery_slot() in 0037. */
export function deliverySlot(part: string | null, kind: string | null, title: string | null): Slot | null {
  const t = (title ?? '').toLowerCase(), k = (kind ?? '').toLowerCase();
  if (part === 'design' || /\b(graphics?|flyers?|posters?|thumbnails?|banners?|logos?|designs?)\b/.test(t)) return 'graphics';
  if (/\b(reels?|shorts?|short form|tiktoks?|stor(y|ies))\b/.test(t)) return 'short';
  if (/\b(long|long form|recaps?|highlights?|documentar(y|ies)|interviews?|youtube)\b/.test(t)) return 'long';
  if (/\bphotos?\b/.test(k) && !/\bvideos?\b/.test(k)) return 'photos';
  if (/\b(photos?|headshots?|portraits?)\b/.test(t) && !/\bvideos?\b/.test(t)) return 'photos';
  return null;
}
/** "Delivery/Photos", or "Delivery" when nothing fits. */
export const deliveryPath = (s: Slot | null) => (s ? SLOT_PATH[s] : DELIVERY);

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

/** Each folder down a path ("Retainers", "IANT", "2026-12"), made where missing. */
export async function ensurePath(from: MegaNode, parts: readonly string[], sleep: Deps['sleep']): Promise<MegaNode> {
  let n = from;
  for (const p of parts) { const parent = n; n = await withRetry(() => ensureDir(parent, p), sleep); }
  return n;
}

/** True when n sits somewhere under top (never move anything outside /Ninety9 Crew). */
export function isUnder(n: MegaNode, top: MegaNode): boolean {
  for (let p = n.parent; p; p = p.parent) if (p === top) return true;
  return false;
}

/** The path of n under top, "Retainers/IANT/2026-12/2026-12-12 Jummah". */
export function pathUnder(n: MegaNode, top: MegaNode): string {
  const parts: string[] = [];
  for (let p: MegaNode | undefined = n; p && p !== top; p = p.parent) parts.unshift(p.name ?? '');
  return parts.join('/');
}

/** Move a folder by handle into target (same node: links keep working). Updates the local tree. */
async function moveInto(node: MegaNode, target: MegaNode, sleep: Deps['sleep']): Promise<void> {
  if (node.parent === target) return;
  if (!node.moveTo) throw new Error('Move is not available.');
  await withRetry(() => node.moveTo!(target), sleep);
  const kids = node.parent?.children;
  if (kids && kids.includes(node)) kids.splice(kids.indexOf(node), 1);
  node.parent = target; target.children?.push(node);
}

/** One job's folders and links. Reuses the saved handle, then a folder with the same name.
 *  relayout: the saved folder is moved (by handle) into its new path first. */
export async function makeShoot(acc: MegaAccount, top: MegaNode, t: Todo, deps: Deps): Promise<Result> {
  const [parents, base, tree] = placeOf(t);
  const r = <T>(fn: () => Promise<T>) => withRetry(fn, deps.sleep);
  // The saved handle wins, wherever the folder is now and whatever it's called (renamed or
  // moved inside MEGA): same node, same links.
  let job: MegaNode | undefined = t.folder_handle ? acc.files[t.folder_handle] : undefined;
  if (job && !job.directory) job = undefined;
  if (job && t.relayout) {
    if (!isUnder(job, top)) throw new Error(`The folder is not inside /${TOP}, so it was not moved.`);
    const target = await ensurePath(top, parents, deps.sleep);
    await moveInto(job, target, deps.sleep);
  }
  if (!job) {
    const p = await ensurePath(top, parents, deps.sleep);
    let name = base;
    // Same name already used by another job in this folder (same day and title): add " (2)", " (3)" ...
    for (let n = 2; n < 20; n++) {
      const found = p.children?.find((c) => isDir(c, name));
      if (!found?.nodeId || !(await deps.handleTaken(found.nodeId, t.shoot_id))) break;
      name = `${base} (${n})`;
    }
    job = await r(() => ensureDir(p, name));
  }
  // Raw, Delivery and its subfolders (parents first). Old 01-04 folders are left alone.
  const made: Record<string, MegaNode> = {};
  for (const path of tree) {
    const i = path.lastIndexOf('/');
    const parent = i < 0 ? job : made[path.slice(0, i)];
    made[path] = await r(() => ensureDir(parent, path.slice(i + 1)));
  }
  // F28: the folder's place in MEGA (https://mega.nz/fm/<handle>), not a public export link.
  // Only the owner can export links from a shared folder (the helper got EACCESS), and export
  // links are view-only anyway. An /fm/ link opens the folder in the person's own MEGA, where a
  // crew member with the Ninety9 Crew share can upload. No MEGA call needed.
  const link = async (n: MegaNode | undefined) => fmLink(n);
  const folder_url = await link(job);
  const raw_url = await link(made[RAW]);
  const delivery_url = await link(made[DELIVERY]);
  const photos_url = await link(made[SLOT_PATH.photos]);
  const short_url = await link(made[SLOT_PATH.short]);
  const long_url = await link(made[SLOT_PATH.long]);
  const graphics_url = await link(made[SLOT_PATH.graphics]);
  const dh = made[DELIVERY]?.nodeId ?? null;
  return {
    shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'made', folder_name: pathUnder(job, top),
    folder_handle: job.nodeId ?? null, folder_url,
    raw_handle: made[RAW]?.nodeId ?? null, raw_url,
    delivery_handle: dh, delivery_url, photos_url, short_url, long_url, graphics_url,
    edits_handle: dh, edits_url: delivery_url, final_handle: dh, final_url: delivery_url, error: null,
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

  // The top folder's handle, for the app's one link to the whole folder. Never stops a run.
  if (acc && deps.saveTop) {
    const top = findTop(acc).node;
    if (top?.nodeId) { try { await deps.saveTop(top.nodeId); } catch { /* next run tries again */ } }
  }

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
      const [, , tree] = placeOf(t);
      await deps.log(true, `dry run: would make /${TOP}/${folderPath(t)}` + (tree.length ? ` with ${tree.join(', ')}` : '') + ' and its links');
      await deps.save({ shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'dry-run', folder_name: folderPath(t), error: null });
    }
    return `dry run: ${todo.length} job(s)`;
  }
  if (!acc) {
    // A made folder waiting to be re-sorted keeps its links: only new ones get the error.
    for (const t of todo) if (!t.relayout) await deps.save({ shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'error', folder_name: folderPath(t), error: loginError });
    await deps.log(false, loginError!);
    return loginError!;
  }

  let made = 0, failed = 0, waiting = 0;
  try {
    const found = findTop(acc);
    let top: MegaNode;
    try { top = found.node ?? await withRetry(() => ensureDir(acc!.root, TOP), deps.sleep); }
    catch (e) {
      const msg = `Could not open /${TOP}: ` + errorText(e, secrets);
      for (const t of todo) if (!t.relayout) await deps.save({ shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'error', folder_name: folderPath(t), error: msg });
      await deps.log(false, msg);
      return msg;
    }
    for (const [i, t] of todo.entries()) {
      // Time guard: the rest stay locked and are picked up by the next run.
      if (deps.timeLeft && deps.timeLeft() < 20_000) { waiting = todo.length - i; break; }
      if (i && deps.gap) await deps.sleep(deps.gap);
      try {
        await deps.save(await makeShoot(acc, top, t, deps));
        made++;
      } catch (e) {
        failed++;
        const msg = jobError(e, found.shared, secrets);
        // A re-sort that fails keeps the folder made (links still work); only the error shows.
        await deps.save(t.relayout
          ? { shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'made', folder_name: folderPath(t), error: 'Not re-sorted: ' + msg }
          : { shoot_id: t.shoot_id, store: t.store ?? 'shoot', status: 'error', folder_name: folderPath(t), error: msg });
        await deps.log(false, `${t.store ?? 'shoot'} ${t.shoot_id}: ${msg}`);
      }
    }
  } finally {
    await acc.close();
  }
  const out = `made ${made}, errors ${failed}` + (waiting ? `, ${waiting} for the next run` : '') + (opsOut ? `; ${opsOut}` : '');
  await deps.log(failed === 0, out);
  return out;
}

/** Renames and moves, each by the folder's handle. The links don't change (same node). One
 *  failing never stops the rest; a folder that's gone from MEGA says so in the app. */
export async function runOps(acc: MegaAccount, list: Op[], deps: Deps, secrets: (string | undefined)[] = []): Promise<string> {
  const found = findTop(acc);
  const top = found.node ?? acc.root.children?.find((c) => isDir(c, TOP));
  let ok = 0, bad = 0;
  for (const op of list) {
    const node = acc.files[op.folder_handle];
    try {
      if (!node || !node.directory) throw new Error('The folder is not in MEGA anymore. Use Make folders now.');
      if (!top) throw new Error(`/${TOP} is not in this MEGA account.`);
      if (!isUnder(node, top)) throw new Error(`The folder is not inside /${TOP}, so it was not changed.`);
      if (op.move_to) {
        // Into the client's place for this job type: Retainers/<Client>/<YYYY-MM> or Marketplace jobs/<Client>.
        const [parents] = placeOf({ day: op.day ?? '', label: node.name ?? 'Job', client: op.move_to, client_kind: op.move_kind ?? 'retainer', type: op.type === 'task' ? 'task' : 'shoot' });
        const target = await ensurePath(top, parents, deps.sleep);
        await moveInto(node, target, deps.sleep);
      }
      if (op.rename_to) {
        const name = clean(op.rename_to).slice(0, MAX_NAME);
        if (!name) throw new Error('Empty name.');
        if (!node.rename) throw new Error('Rename is not available.');
        if (node.name !== name) await withRetry(() => node.rename!(name), deps.sleep);
        node.name = name;
      }
      await deps.saveOp?.(op, pathUnder(node, top), null);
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
