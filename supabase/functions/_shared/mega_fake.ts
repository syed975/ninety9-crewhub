// A fake megajs account for the MEGA tests (no network; mega.nz is never called). Not a test
// file itself: mega_test.ts and mega_sorter_test.ts import it.
import { type Deps, type MegaAccount, type MegaNode, RETAINERS, type Result, type Todo, TOP } from './mega.ts';

// ---------------------------------------------------------------- fake megajs

let seq = 0;
export interface Fake { calls: { mkdir: number; link: number; move?: number; deleted?: number }; failOn?: (name: string) => Error | null; readOnly?: Set<MegaNode> }
export function node(fake: Fake, files: Record<string, MegaNode>, name: string | null, parent?: MegaNode): MegaNode {
  const n: MegaNode = {
    nodeId: 'h' + (++seq), name, directory: true, children: [], parent,
    mkdir(child: string) {
      if (fake.readOnly?.has(n)) return Promise.reject(new Error('EACCESS (-11): Access violation'));
      const err = fake.failOn?.(child);
      if (err) return Promise.reject(err);
      fake.calls.mkdir++;
      const c = node(fake, files, child, n);
      if (fake.readOnly?.has(n)) fake.readOnly.add(c);
      n.children!.push(c);
      return Promise.resolve(c);
    },
    moveTo(t: MegaNode) { fake.calls.move = (fake.calls.move ?? 0) + 1; return Promise.resolve(t); },
    // Not part of MegaNode (the sorter never deletes); counted so a test can prove it.
    ...({ delete() { fake.calls.deleted = (fake.calls.deleted ?? 0) + 1; return Promise.resolve(); } }),
    rename(to: string) { n.name = to; return Promise.resolve(); },
    link() { fake.calls.link++; return Promise.resolve(`https://mega.nz/folder/${n.nodeId}#key`); },
  };
  files[n.nodeId!] = n;
  return n;
}
export function account(fake: Fake): MegaAccount & { closed: boolean } {
  const files: Record<string, MegaNode> = {};
  const acc = { root: node(fake, files, 'Cloud Drive'), files, closed: false, close() { acc.closed = true; } };
  return acc;
}

export const todo = (id: string, label = 'IANT Jummah', kind = 'Video', day = '2026-12-12', handle: string | null = null, client: string | null = 'IANT'): Todo =>
  ({ shoot_id: id, day, label, kind, status: 'queued', folder_handle: handle, final_handle: null, client });
/** The folders at a path under /Ninety9 Crew (default: IANT's December 2026 retainer month). */
export const under = (acc: MegaAccount, ...path: string[]) => {
  let n: MegaNode | undefined = acc.root.children!.find((c) => c.name === TOP);
  for (const p of path.length ? path : [RETAINERS, 'IANT', '2026-12']) n = n?.children?.find((c) => c.name === p);
  return n?.children ?? [];
};
export const RET = (client: string, month = '2026-12') => [RETAINERS, client, month];

export function deps(acc: MegaAccount | null, list: Todo[], extra: Partial<Deps> = {}) {
  const saved: Result[] = [], logs: [boolean, string][] = [];
  const d: Deps = {
    connect: () => Promise.resolve(acc),
    claim: () => Promise.resolve(list),
    save: (r) => { saved.push(r); return Promise.resolve(); },
    log: (ok, msg) => { logs.push([ok, msg]); return Promise.resolve(); },
    handleTaken: () => Promise.resolve(false),
    sleep: () => Promise.resolve(),
    ...extra,
  };
  return { d, saved, logs };
}

