// The offline queue's rules, with no browser or network code so they can be unit tested
// (tests/outbox). src/lib/outbox.ts stores the queue on the phone and does the sending.
//
// A queued action keeps the time it was tapped (`at`) and a client id. The server functions
// (0031: clock_in_at, clock_out_at, check_in_at, shoot_confirm) use both, so sending the
// same action twice does no harm and hours keep the real times.

export type OpKind = 'clock_in' | 'clock_out' | 'check_in' | 'confirm';

export interface Op {
  id: string;        // client id: becomes the clock id (clock_in) or out_client_id (clock_out)
  kind: OpKind;
  person: string;    // who tapped it; only replayed while that person is signed in
  at: string;        // ISO time it was tapped
  shoot?: string | null;
  ticket?: string | null;
  note?: string | null;
  seen?: string | null; // confirm: the call key that was on screen
}

/** ok: done. offline: no signal, keep it for later. error: the server said no, drop it. */
export type SendResult = { ok: true } | { offline: true } | { error: string };

/** True when a failed request never reached the server (no signal, DNS, timeout). */
export function isNetworkError(error: { message?: string; code?: string } | null, online: boolean): boolean {
  if (!error) return false;
  if (!online) return true;
  // supabase-js puts fetch failures in message with an empty code. Server errors have a code.
  return !error.code && /failed to fetch|networkerror|network request failed|load failed|timed? ?out/i.test(error.message ?? '');
}

export interface ReplayOut { left: Op[]; sent: Op[]; failed: { op: Op; error: string }[] }

/**
 * Send this person's queued actions in the order they were tapped. Stops at the first one
 * that can't reach the server (it and everything after it stay queued, in order). One the
 * server refuses is dropped and reported. Other people's actions are kept untouched.
 */
export async function replay(queue: Op[], person: string, send: (op: Op) => Promise<SendResult>): Promise<ReplayOut> {
  const out: ReplayOut = { left: [], sent: [], failed: [] };
  let stopped = false;
  for (const op of queue) {
    if (op.person !== person || stopped) { out.left.push(op); continue; }
    const r = await send(op);
    if ('ok' in r) out.sent.push(op);
    else if ('offline' in r) { stopped = true; out.left.push(op); }
    else out.failed.push({ op, error: r.error });
  }
  return out;
}

export interface ClockLite { id: string; ticket_id: string | null; started_at: string; note: string | null; pending?: boolean }

/** The clock as it will be once the queue is sent: queued clock in/out applied in order. */
export function clockAfter(base: ClockLite | null, queue: Op[], person: string): ClockLite | null {
  let c = base;
  for (const op of queue) {
    if (op.person !== person) continue;
    if (op.kind === 'clock_in' && !c) c = { id: op.id, ticket_id: op.ticket ?? null, started_at: op.at, note: op.note ?? null, pending: true };
    else if (op.kind === 'clock_out') c = null;
  }
  return c;
}

/** Plain text for what a queued action was, for "not sent" messages. */
export const opName: Record<OpKind, string> = {
  clock_in: 'Clock in', clock_out: 'Clock out', check_in: 'Check-in', confirm: 'Got it',
};

/** "Sent 2 saved actions." plus one line per refused action. Null when nothing happened. */
export function replayMessage(r: ReplayOut, plain: (error: string) => string): string | null {
  const parts: string[] = [];
  if (r.sent.length) parts.push(r.sent.length === 1 ? `${opName[r.sent[0].kind]} sent.` : `Sent ${r.sent.length} saved actions.`);
  for (const f of r.failed) parts.push(`${opName[f.op.kind]} not sent: ${plain(f.error)}`);
  return parts.length ? parts.join(' ') : null;
}
