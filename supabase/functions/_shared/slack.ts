// Slack helpers for CrewHub: request signature check, posting, and message layouts.
// Secrets: SLACK_BOT_TOKEN (bot @CrewHub), SLACK_SIGNING_SECRET.
// Money (hours/pay summaries) goes ONLY to #ops. Ticket posts never show prices or pay.

export const CHANNELS = {
  tickets: 'C0CR8L0936D',
  shoots: 'C0CR1F1URA9',
  edits: 'C0CR4QLMW4E',
  crewNeeds: 'C0CQRCASMAT',
  ops: 'C0CS14W3VBJ', // private; the only place money may be posted
} as const;

/** The CrewHub app. Links in Slack messages point here. */
export const APP_URL = 'https://crewhub.ninety9studios.com';

const enc = new TextEncoder();

async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time string compare. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Slack's v0 request signature: HMAC-SHA256("v0:<timestamp>:<raw body>") with the signing
 * secret. Rejects requests older than 5 minutes (replay protection).
 */
export async function verifySlack(
  secret: string, timestamp: string | null, signature: string | null, rawBody: string, nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!secret || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) return false;
  const expected = 'v0=' + await hmacHex(secret, `v0:${timestamp}:${rawBody}`);
  return safeEqual(expected, signature);
}

/** Call a Slack Web API method with the bot token. Returns Slack's JSON (ok may be false). */
// deno-lint-ignore no-explicit-any
export async function slack(method: string, body: Record<string, unknown>): Promise<any> {
  const token = Deno.env.get('SLACK_BOT_TOKEN');
  if (!token) throw new Error('SLACK_BOT_TOKEN is not set');
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) console.error(`slack ${method}: ${data.error}`);
  return data;
}

export const post = (channel: string, text: string, blocks?: unknown[]) => slack('chat.postMessage', { channel, text, blocks, unfurl_links: false });
/** DM a Slack user (bot opens the IM itself; needs im:write). */
export const dm = (slackUserId: string, text: string) => slack('chat.postMessage', { channel: slackUserId, text });

// ---------------------------------------------------------------- layouts

export type TicketLite = {
  id: string; part: string; title: string; kind: string | null; day: string | null; due: string | null;
  start_time: string | null; end_time: string | null; place: string | null; est_hours: number; client: string | null;
};

const fmtDay = (d: string | null) => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'date TBD';

/**
 * One #tickets post per job (all parts that share a group). Buttons:
 *   Grab shoot + edit (shoot ticket id, with_edit) · Shoot only (shoot id) · Edit only (edit id)
 * No prices, no pay.
 */
export function ticketBlocks(parts: TicketLite[]): { text: string; blocks: unknown[] } {
  const shoot = parts.find((p) => p.part === 'shoot');
  const edit = parts.find((p) => p.part === 'edit' || p.part === 'design');
  const head = shoot ?? edit!;
  const client = head.client ? `${head.client} · ` : '';
  const lines: string[] = [];
  if (shoot) {
    const time = [shoot.start_time, shoot.end_time].filter(Boolean).join('–');
    lines.push(`*Shoot* · ${fmtDay(shoot.day)}${time ? ' · ' + time : ''}${shoot.place ? ' · ' + shoot.place : ''}${shoot.est_hours ? ` · ${shoot.est_hours}h` : ''}`);
  }
  if (edit) lines.push(`*${edit.part === 'design' ? 'Design' : 'Edit'}*${edit.due ? ' · due ' + fmtDay(edit.due) : ''}${edit.est_hours ? ` · ~${edit.est_hours}h` : ''}`);
  const buttons: unknown[] = [];
  if (shoot && edit) buttons.push({ type: 'button', style: 'primary', action_id: 'grab_shoot_edit', value: shoot.id, text: { type: 'plain_text', text: 'Grab shoot + edit' } });
  if (shoot) buttons.push({ type: 'button', action_id: 'grab_shoot', value: shoot.id, text: { type: 'plain_text', text: shoot && edit ? 'Shoot only' : 'Grab shoot' } });
  if (edit) buttons.push({ type: 'button', action_id: 'grab_edit', value: edit.id, text: { type: 'plain_text', text: shoot ? 'Edit only' : `Grab ${edit.part}` } });
  const title = `${client}${head.title.replace(/ – edit$/, '')}${head.kind ? ' · ' + head.kind : ''}`;
  return {
    text: `New ticket: ${title}`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `*${title}*\n${lines.join('\n')}` } },
      { type: 'actions', elements: buttons },
    ],
  };
}

/** The same post after someone took parts of it: buttons replaced by who has what. */
export function takenBlocks(parts: (TicketLite & { status: string; person: string | null })[]): { text: string; blocks: unknown[] } {
  const base = ticketBlocks(parts);
  const open = parts.filter((p) => p.status === 'open');
  const who = parts.filter((p) => p.person).map((p) => `${p.part === 'shoot' ? 'Shoot' : p.part === 'design' ? 'Design' : 'Edit'}: ${p.person}`);
  const blocks: unknown[] = [base.blocks[0], { type: 'context', elements: [{ type: 'mrkdwn', text: who.length ? `Taken · ${who.join(' · ')}` : 'Open' }] }];
  if (open.length) blocks.push(ticketBlocks(open).blocks[1]);
  return { text: base.text, blocks };
}

/**
 * Reply to a Slack user CrewHub doesn't know yet: a "Link my Slack" button that opens
 * CrewHub at /link-slack?code=XXXXXX (one tap), plus the code to type on Me as a fallback.
 * A url button still sends Slack an action (action_id link_slack); slack-actions ignores it.
 */
export function linkPrompt(code: string): { text: string; blocks: unknown[] } {
  const url = `${APP_URL}/link-slack?code=${encodeURIComponent(code)}`;
  const text = `Your Slack isn't linked to CrewHub yet. Tap Link my Slack, then tap Grab again. Or enter code ${code} on CrewHub → Me. It works for 30 minutes.`;
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: "Your Slack isn't linked to CrewHub yet. Tap the button, sign in, then come back and tap Grab again." } },
      { type: 'actions', elements: [{ type: 'button', style: 'primary', action_id: 'link_slack', url, text: { type: 'plain_text', text: 'Link my Slack' } }] },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `Or enter code *${code}* on CrewHub → Me → Link Slack. Works for 30 minutes.` }] },
    ],
  };
}

// ---------------------------------------------------------------- claim alerts (0014)

/** DM to Zuhayr when someone claims a name on "Who are you?". */
export function claimAlertText(name: string, email: string | null): string {
  return `${name} wants to sign in to CrewHub (${email || 'no email'}). Approve in Crew hub → Approvals: ${APP_URL}`;
}
