// The cockpit's runner call (0065). Pure, so remote_fire_test.ts covers it; remote-fire/index.ts
// does the I/O. One POST per press starts one Remote runner run (a Claude Code routine). There is
// no idempotency key, so a call is never retried: a failure marks the press failed and Zuhayr can
// press again.

export const NOT_CONNECTED = 'Remote runner not connected yet';
/** Only the routine fire endpoint: a mistyped secret can't send presses anywhere else. */
export const RUNNER_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[A-Za-z0-9_-]{1,100}\/fire$/;

/** The request, or null when the secrets are missing or the URL isn't a routine fire URL. */
export function runnerRequest(url: string | undefined, token: string | undefined, press: unknown): [string, RequestInit] | null {
  if (!url || !token || !RUNNER_URL.test(url.trim())) return null;
  return [url.trim(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'experimental-cc-routine-2026-04-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: JSON.stringify(press) }),
  }];
}

/** What the press becomes from the routine's answer: picked with the run link, or failed with why. */
export function firedFrom(status: number, body: unknown): { ok: boolean; session_url: string | null; error: string | null } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const link = [b.claude_code_session_url, b.session_url].find((x) => typeof x === 'string' && /^https:\/\//.test(x)) as string | undefined;
  if (status >= 200 && status < 300) return { ok: true, session_url: link?.slice(0, 300) ?? null, error: null };
  const msg = typeof (b.error as Record<string, unknown> | undefined)?.message === 'string' ? String((b.error as Record<string, unknown>).message) : '';
  return { ok: false, session_url: null, error: `The runner said ${status}${msg ? ': ' + msg.slice(0, 200) : ''}. Press again to retry.` };
}

// F54: every kind that needs another task started, paused or resumed waits for the hourly Remote
// helper chat. F55: 'drop' (a data drop) is NOT one: the API runner reads the files right away.
export const HELPER_KINDS = new Set(['run', 'action', 'command', 'approve', 'edit', 'reject', 'wake', 'remind', 'decide', 'pause', 'resume', 'refresh']);
export const isHelperKind = (kind: unknown): boolean => HELPER_KINDS.has(String(kind));
