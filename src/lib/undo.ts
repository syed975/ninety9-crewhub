// Toasts and Undo (F14). Every tap answers at once: a reversible action (Got it, accept an
// offer, an onboarding tick, mark read) changes the screen right away and shows
// "<done> · Undo" for 5 seconds. The server call goes out when the toast closes, so Undo
// only has to put the screen back: nothing was sent. If the call then fails, the screen is
// put back and the error shows instead.
//
// Leaving the app (tab hidden, page closed) sends anything still waiting straight away, so a
// tap is never lost. Irreversible actions (decline, give back, delete) keep the ask() sheet.
//
// The shell owns the toast element and registers it with setToastHost().

type Host = (msg: string, undo?: () => void, ms?: number) => void;
let host: Host = () => {};

/** The shell's toast. Called once per shell. */
export function setToastHost(fn: Host): void {
  host = fn;
}

/** A short status line ("Saved."), or an error. */
export function toast(msg: string): void {
  host(msg);
}

interface Pending { run: () => Promise<void>; timer: number }
const waiting = new Set<Pending>();
let afterAll: (() => void)[] = [];

export interface Undoable {
  /** Change the screen now (hide the row, tick the box). */
  apply: () => void;
  /** Put the screen back (Undo, or the call failed). */
  revert: () => void;
  /** The server call. Returns an error message, or null when it worked. */
  commit: () => Promise<string | null>;
  /** After the call, e.g. reload the screen's data. */
  after?: (err: string | null) => void;
}

/** Do it now on screen, send it in 5 s unless Undo is tapped. */
export function undoable(msg: string, a: Undoable, ms = 5000): void {
  a.apply();
  const p: Pending = {
    timer: 0,
    run: async () => {
      waiting.delete(p);
      const err = await a.commit().catch((e: unknown) => (e instanceof Error ? e.message : 'That didn\'t go through.'));
      if (err) { a.revert(); toast(err); }
      a.after?.(err);
      if (!waiting.size) { const fns = afterAll; afterAll = []; fns.forEach((f) => f()); }
    },
  };
  p.timer = window.setTimeout(() => void p.run(), ms);
  waiting.add(p);
  host(msg, () => {
    window.clearTimeout(p.timer);
    waiting.delete(p);
    a.revert();
    toast('Undone.');
    if (!waiting.size) { const fns = afterAll; afterAll = []; fns.forEach((f) => f()); }
  }, ms);
}

/** True while an action is waiting for its Undo window to close. */
export const undoPending = (): boolean => waiting.size > 0;

/** Run fn now, or once nothing is waiting (so a live redraw doesn't bring back a hidden row). */
export function whenSettled(fn: () => void): void {
  if (!waiting.size) fn();
  else afterAll.push(fn);
}

/** Send everything that's waiting now. */
export function flushUndo(): void {
  for (const p of [...waiting]) { window.clearTimeout(p.timer); void p.run(); }
}

window.addEventListener('pagehide', flushUndo);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushUndo(); });
