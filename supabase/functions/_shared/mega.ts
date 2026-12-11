// MEGA footage folders (0035), the part with no network: folder names, making the folders,
// and the run over every shoot. megajs and the database are passed in (mega_live.ts), so the
// unit test (mega_test.ts) runs this with a fake MEGA account.
//
// For each shoot: /Ninety9 Crew/<YYYY-MM-DD> <public title or client> - <job type>/
// with 01 Raw, 02 Selects, 03 Edits, 04 Final. Two export links: the shoot folder (team
// view) and 04 Final (client delivery). Export links are view only: crew upload through the
// shared "Ninety9 Crew" folder in their own MEGA app (README, "MEGA folders").

export const TOP = 'Ninety9 Crew';
export const SUBFOLDERS = ['01 Raw', '02 Selects', '03 Edits', '04 Final'] as const;
export const FINAL = '04 Final';
export const MAX_NAME = 120;

/** The bits of a megajs MutableFile we use. */
export interface MegaNode {
  nodeId?: string;
  name: string | null;
  directory: boolean;
  children?: MegaNode[];
  mkdir(name: string): Promise<MegaNode>;
  link(opts?: { noKey?: boolean }): Promise<string>;
}
/** The bits of a megajs Storage we use (after login). */
export interface MegaAccount {
  root: MegaNode;
  files: Record<string, MegaNode>;
  close(): Promise<void> | void;
}

/** One shoot from mega_claim(). */
export interface Todo {
  shoot_id: string; day: string; label: string; kind: string; status: string;
  folder_handle: string | null; final_handle: string | null;
}
/** What gets written back to shoot_storage. */
export interface Result {
  shoot_id: string; status: 'made' | 'error' | 'dry-run'; folder_name: string;
  folder_handle?: string | null; folder_url?: string | null; final_handle?: string | null; final_url?: string | null;
  error?: string | null;
}

export interface Deps {
  /** Work list (locked for this run). withDry: secrets are set, so dry-run rows count too. */
  claim(withDry: boolean): Promise<Todo[]>;
  save(r: Result): Promise<void>;
  log(ok: boolean, msg: string): Promise<void>;
  /** Log in once. null = no secrets: dry run. */
  connect(): Promise<MegaAccount | null>;
  /** True when this folder handle already belongs to another shoot (two shoots, same name). */
  handleTaken(handle: string, shootId: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** Pause between shoots, ms. */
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

/** "<YYYY-MM-DD> <label> - <kind>", at most MAX_NAME characters. The label is shortened
 *  first so the date and job type always stay. */
export function folderName(day: string, label: string, kind: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : 'no-date';
  const k = clean(kind).slice(0, 30) || 'Shoot';
  const room = MAX_NAME - d.length - k.length - 4; // two spaces, " - "
  const l = clean(label).slice(0, Math.max(room, 1)).trim() || 'Shoot';
  return `${d} ${l} - ${k}`;
}

const isDir = (n: MegaNode, name: string) => n.directory && n.name === name;

/** The child folder with this name, or a new one. Never makes a second folder with the same name. */
export async function ensureDir(parent: MegaNode, name: string): Promise<MegaNode> {
  return parent.children?.find((c) => isDir(c, name)) ?? await parent.mkdir(name);
}

/** MEGA busy / rate limit / network: worth another try. */
export function retryable(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e);
  return /EAGAIN|ERATELIMIT|\(-3\)|\(-4\)|rate.?limit|timed? ?out|network|fetch failed|ECONNRESET|\b50[234]\b/i.test(m);
}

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

/** One shoot's folders and links. Reuses the saved handle, then a folder with the same name. */
export async function makeShoot(acc: MegaAccount, top: MegaNode, t: Todo, deps: Deps): Promise<Result> {
  const base = folderName(t.day, t.label, t.kind);
  const r = (fn: () => Promise<MegaNode | string>) => withRetry(fn, deps.sleep);
  let shoot: MegaNode | undefined = t.folder_handle ? acc.files[t.folder_handle] : undefined;
  if (shoot && !shoot.directory) shoot = undefined;
  let name = shoot?.name ?? base;
  if (!shoot) {
    // Same name already used by another shoot (same day, title and type): add " (2)", " (3)" ...
    for (let n = 2; n < 20; n++) {
      const found = top.children?.find((c) => isDir(c, name));
      if (!found?.nodeId || !(await deps.handleTaken(found.nodeId, t.shoot_id))) break;
      name = `${base} (${n})`;
    }
    shoot = await r(() => ensureDir(top, name)) as MegaNode;
  }
  let final: MegaNode | undefined;
  for (const sub of SUBFOLDERS) {
    const d = await r(() => ensureDir(shoot!, sub)) as MegaNode;
    if (sub === FINAL) final = d;
  }
  const folder_url = await r(() => shoot!.link()) as string;
  const final_url = await r(() => final!.link()) as string;
  return {
    shoot_id: t.shoot_id, status: 'made', folder_name: name,
    folder_handle: shoot.nodeId ?? null, folder_url, final_handle: final!.nodeId ?? null, final_url, error: null,
  };
}

/** Error text for the shoot page: short, and never the account email or password. */
export function errorText(e: unknown, secrets: (string | undefined)[] = []): string {
  let m = String((e as Error)?.message ?? e) || 'Unknown error';
  for (const s of secrets) if (s) m = m.split(s).join('***');
  return m.replace(/\s+/g, ' ').slice(0, 300);
}

/** Everything one run does. One shoot failing never stops the rest. */
export async function runMegaFolders(deps: Deps, secrets: (string | undefined)[] = []): Promise<string> {
  let acc: MegaAccount | null = null;
  let loginError: string | null = null;
  try { acc = await deps.connect(); }
  catch (e) { loginError = 'MEGA login failed: ' + errorText(e, secrets); }

  const todo = await deps.claim(acc !== null);
  if (!todo.length) {
    await acc?.close();
    if (loginError) await deps.log(false, loginError);
    return loginError ?? 'nothing to make';
  }

  // No secrets: say what would be made, write nothing to MEGA.
  if (!acc && !loginError) {
    for (const t of todo) {
      const name = folderName(t.day, t.label, t.kind);
      await deps.log(true, `dry run: would make /${TOP}/${name}/{${SUBFOLDERS.join(', ')}} and 2 links`);
      await deps.save({ shoot_id: t.shoot_id, status: 'dry-run', folder_name: name, error: null });
    }
    return `dry run: ${todo.length} shoot(s)`;
  }
  if (!acc) {
    for (const t of todo) await deps.save({ shoot_id: t.shoot_id, status: 'error', folder_name: folderName(t.day, t.label, t.kind), error: loginError });
    await deps.log(false, loginError!);
    return loginError!;
  }

  let made = 0, failed = 0;
  try {
    let top: MegaNode;
    try { top = await withRetry(() => ensureDir(acc!.root, TOP), deps.sleep); }
    catch (e) {
      const msg = `Could not open /${TOP}: ` + errorText(e, secrets);
      for (const t of todo) await deps.save({ shoot_id: t.shoot_id, status: 'error', folder_name: folderName(t.day, t.label, t.kind), error: msg });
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
        const msg = errorText(e, secrets);
        await deps.save({ shoot_id: t.shoot_id, status: 'error', folder_name: folderName(t.day, t.label, t.kind), error: msg });
        await deps.log(false, `shoot ${t.shoot_id}: ${msg}`);
      }
    }
  } finally {
    await acc.close();
  }
  const out = `made ${made}, errors ${failed}`;
  await deps.log(failed === 0, out);
  return out;
}
