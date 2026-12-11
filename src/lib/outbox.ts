// Offline queue for the field taps: clock in, clock out, "I'm here" and Got it. With no
// signal the tap is saved on this phone (localStorage) with the time it was tapped, the
// screen says "Saved, will send when online", and the queue is sent in order when the
// phone is back online (or the app is opened again). The rules live in outbox-core.ts.
//
// Safe to send twice: every queued action has a client id and the 0031 functions use it
// (clock_in_at, clock_out_at, check_in_at, shoot_confirm). Each action is only sent while
// the person who tapped it is signed in.
import { supabase } from './supabase';
import { clockAfter, isNetworkError, replay, replayMessage, type ClockLite, type Op, type OpKind, type SendResult } from './outbox-core';

export const QUEUED = 'Saved, will send when online.';
const KEY = 'crewhub-outbox';

function load(): Op[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Op[]; } catch { return []; }
}
function save(ops: Op[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(ops)); } catch { /* storage full or blocked */ }
}

const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16)));

// One literal call per kind (scripts/api-smoke.mjs checks these names and arguments).
async function call(op: Op): Promise<{ data: unknown; error: { message: string; code?: string } | null }> {
  switch (op.kind) {
    case 'clock_in': return supabase.rpc('clock_in_at', { client_id: op.id, at: op.at, ticket: op.ticket ?? null, note: op.note ?? null });
    case 'clock_out': return supabase.rpc('clock_out_at', { client_id: op.id, at: op.at, note: op.note ?? null });
    case 'check_in': return supabase.rpc('check_in_at', { shoot: op.shoot, at: op.at });
    case 'confirm': return supabase.rpc('shoot_confirm', { shoot: op.shoot, seen: op.seen ?? null, at: op.at });
  }
}

async function send(op: Op): Promise<SendResult> {
  try {
    const { error } = await call(op);
    if (!error) return { ok: true };
    return isNetworkError(error, navigator.onLine) ? { offline: true } : { error: error.message };
  } catch {
    return { offline: true }; // fetch threw: the request never got an answer
  }
}

export interface RunResult { queued: boolean; error: { message: string } | null; data?: unknown }

/**
 * Do a field action now, or queue it when there's no signal. Anything already queued goes
 * first, so the server always sees taps in the order they were made.
 */
export async function runOrQueue(kind: OpKind, person: string, fields: Omit<Op, 'id' | 'kind' | 'person' | 'at'>): Promise<RunResult> {
  const op: Op = { id: uuid(), kind, person, at: new Date().toISOString(), ...fields };
  if (load().some((o) => o.person === person)) await flush();
  if (!navigator.onLine || load().some((o) => o.person === person)) {
    save([...load(), op]);
    return { queued: true, error: null };
  }
  try {
    const { data, error } = await call(op);
    if (error && isNetworkError(error, navigator.onLine)) { save([...load(), op]); return { queued: true, error: null }; }
    return { queued: false, error, data };
  } catch {
    save([...load(), op]);
    return { queued: true, error: null };
  }
}

/** Queued actions of one kind for this person (to show "waiting to send"). */
export function pending(person: string, kind: OpKind, shoot?: string): Op[] {
  return load().filter((o) => o.person === person && o.kind === kind && (shoot === undefined || o.shoot === shoot));
}

/** Your clock with queued clock in/out applied. */
export function clockWithQueue<T extends ClockLite>(base: T | null, person: string): ClockLite | null {
  return clockAfter(base, load(), person);
}

// ---------------------------------------------------------------- replay

let me: string | null = null;
let notice: ((msg: string) => void) | null = null;
let flushing: Promise<void> | null = null;

const PLAIN: [RegExp, string][] = [
  [/ALREADY_CLOCKED_IN/, 'you were already clocked in.'],
  [/NOT_CLOCKED_IN/, 'you were not clocked in.'],
  [/NOT_TODAY/, 'it was not the shoot day.'],
  [/NOT_YOURS/, "that shoot isn't yours now."],
];
const plain = (m: string) => PLAIN.find(([re]) => re.test(m))?.[1] ?? m;

/** Send the signed-in person's queue now. One run at a time. */
export function flush(): Promise<void> {
  if (!me || !navigator.onLine) return Promise.resolve();
  if (flushing) return flushing;
  const person = me;
  flushing = (async () => {
    const r = await replay(load(), person, send);
    // Keep anything queued while this ran (it's after what was sent, so order holds).
    const done = new Set([...r.sent, ...r.failed.map((f) => f.op)].map((o) => o.id));
    save(load().filter((o) => !done.has(o.id)));
    const msg = replayMessage(r, plain);
    if (msg) notice?.(msg);
  })().finally(() => { flushing = null; });
  return flushing;
}

/** Called by the shell after sign-in: who's signed in, and where to show "sent" messages. */
export function startOutbox(person: string, onNotice: (msg: string) => void): void {
  me = person;
  notice = onNotice;
  void flush();
}

window.addEventListener('online', () => { void flush(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void flush(); });
