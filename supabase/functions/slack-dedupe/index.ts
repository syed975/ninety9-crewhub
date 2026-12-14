// slack-dedupe — one-time cleanup of the duplicate #tickets posts from 12/13 8:00 PM (several
// sweeps posted the same jobs at once; fixed in 0073 / _shared/slack_once.ts).
//
// Service role key or cron secret only (isTrustedCaller); never from the app.
//   POST                 dry run: lists what it would delete, deletes nothing
//   POST ?apply=1        deletes those posts (chat.delete; the bot can delete only its own posts)
//   &oldest=<unix ts>    optional: only look at posts after this time
// Rules (pickDuplicates): only posts by our bot, only when another bot post shows the same job,
// never a post a ticket points to (tickets.slack_ts); if no copy is referenced, the oldest stays.
// Reads #tickets history (needs channels:history; reports the Slack error if missing).
import { admin, isTrustedCaller, json, logSync } from '../_shared/db.ts';
import { CHANNELS, slack } from '../_shared/slack.ts';
import { pickDuplicates, type SlackMessage } from '../_shared/slack_once.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!(await isTrustedCaller(req))) return json({ error: 'unauthorized' }, 401);
  const q = new URL(req.url).searchParams;
  const apply = q.get('apply') === '1';
  const oldest = q.get('oldest') ?? undefined;

  const me = await slack('auth.test', {});
  if (!me.ok || !me.bot_id) return json({ ok: false, error: `auth.test: ${me.error ?? 'no bot_id'}` }, 500);

  const messages: SlackMessage[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const h = await slack('conversations.history', { channel: CHANNELS.tickets, limit: 200, cursor, oldest });
    if (!h.ok) return json({ ok: false, error: `conversations.history: ${h.error}` }, 500);
    messages.push(...(h.messages ?? []));
    cursor = h.response_metadata?.next_cursor;
    if (!cursor) break;
  }

  const { data: refs, error } = await admin().from('tickets').select('slack_ts').not('slack_ts', 'is', null);
  if (error) return json({ ok: false, error: error.message }, 500);
  const referenced = new Set((refs ?? []).map((r) => r.slack_ts as string));

  const doomed = pickDuplicates(messages, me.bot_id, referenced);
  const rows = doomed.map((d) => ({ ts: d.ts, job: d.key.split('\n')[0].replace(/\*/g, '').slice(0, 120) }));
  if (!apply) return json({ ok: true, dry: true, scanned: messages.length, would_delete: rows.length, posts: rows });

  let deleted = 0;
  const failed: { ts: string; error: string }[] = [];
  for (const d of doomed) {
    const r = await slack('chat.delete', { channel: CHANNELS.tickets, ts: d.ts });
    if (r.ok || r.error === 'message_not_found') deleted++;
    else failed.push({ ts: d.ts, error: r.error });
  }
  await logSync('slack', failed.length === 0, `dedupe: deleted ${deleted} duplicate #tickets post(s)${failed.length ? `, ${failed.length} failed` : ''}`);
  return json({ ok: failed.length === 0, dry: false, scanned: messages.length, deleted, failed, posts: rows });
});
