// The app frame's reads (who I am, my profile, the module list, the team look), once per app
// load (F49). Sign-in events, the shell and the theme each asked for them on their own: three
// current_person calls and two profiles reads on one open. Now each is one shared promise.
// forgetFrame() drops them: on sign-in / sign-out (auth.ts), pull to refresh and Retry (shell.ts),
// and after a save that changes them (data.ts, hub.ts). A failed read is not kept.
const memo = new Map<string, Promise<unknown>>();

/** The shared answer for key, asking fn() only the first time. */
export function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let p = memo.get(key) as Promise<T> | undefined;
  if (!p) {
    p = fn();
    memo.set(key, p);
    p.catch(() => { if (memo.get(key) === p) memo.delete(key); });
  }
  return p;
}

/** Ask again next time: one key, or every frame read. */
export function forgetFrame(key?: string): void {
  if (key) memo.delete(key); else memo.clear();
}
