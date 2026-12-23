// Notifications (0021), server side.
//
//   notify()            make an in-app notification (same rules as SQL notify(): merges a repeat
//                       about the same thing within 10 minutes). Used by the Notion sync for
//                       "shoot" news; the other kinds come from database triggers.
//   sendNotifications() the notify-send step: takes unsent rows (take_notifications) and sends
//                       a Web Push with the same title/body/link, plus a Slack DM for the kinds
//                       in SLACK_HERE. Each person's settings (notification_prefs) are checked
//                       in SQL. In-app rows are always made.
//   slackAllowed()      for the Slack DMs other code already sends (grab, shoot): false when the
//                       person turned that kind off on Me.
import { admin } from './db.ts';
import { sendPush } from './push.ts';
import { CHANNELS, dm, post } from './slack.ts';
import { linkInvitedSlack, slackLookup } from './slack_invite.ts';
import { isTestEmail, megaOpsText, pushUrl, SLACK_HERE, slackText, type Kind } from './notify_text.ts';

export { SLACK_HERE, type Kind };

export async function notify(person: string, kind: Kind, title: string, body: string | null, link: string | null, ref: string | null = null): Promise<void> {
  const { error } = await admin().rpc('notify', { person, kind, title, body, link, ref });
  if (error) console.error(`notify ${kind}: ${error.message}`); // never breaks the caller
}

const prefCache = new Map<string, string[]>();
/** True unless this person turned Slack off for this kind. Cached for the run. */
export async function slackAllowed(person: string, kind: Kind): Promise<boolean> {
  if (!prefCache.has(person)) {
    const { data } = await admin().from('notification_prefs').select('off_slack').eq('person_id', person).maybeSingle();
    prefCache.set(person, (data?.off_slack as string[] | undefined) ?? []);
  }
  return !prefCache.get(person)!.includes(kind);
}
/** Clear the cache at the start of a run (settings may have changed). */
export const resetPrefs = () => prefCache.clear();

type Row = { id: string; person_id: string; kind: Kind; title: string; body: string | null; link: string | null; push: boolean; slack: boolean; slack_id: string | null };

export async function sendNotifications(): Promise<string> {
  let pushed = 0, slacked = 0, total = 0;
  for (let round = 0; round < 5; round++) { // up to 250 per run; the rest wait for the next one
    const { data, error } = await admin().rpc('take_notifications', { batch: 50 });
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    total += rows.length;
    // E2E test people (@example.test, staging): the in-app row stays, nothing is pushed or DMed.
    const ids = [...new Set(rows.map((n) => n.person_id))];
    const { data: ppl } = ids.length ? await admin().from('people').select('id, email').in('id', ids) : { data: [] };
    const test = new Set((ppl ?? []).filter((p) => isTestEmail(p.email)).map((p) => p.id));
    for (const n of rows) {
      if (test.has(n.person_id)) continue;
      if (n.push) {
        try { const r = await sendPush([n.person_id], { title: n.title, body: n.body ?? '', url: pushUrl(n.id, n.link) }); if (r?.sent) pushed++; }
        catch (e) { console.error(`push ${n.id}: ${(e as Error).message}`); }
      }
      if (n.slack && n.slack_id && SLACK_HERE.includes(n.kind)) {
        try { if ((await dm(n.slack_id, slackText(n.title, n.body, n.link))).ok) slacked++; }
        catch (e) { console.error(`slack ${n.id}: ${(e as Error).message}`); }
      }
    }
    if (rows.length < 50) break;
  }
  // MEGA folder accepted (0043): one #ops line each. take_mega_ops() marks them as it returns
  // them, so a failed post is not repeated.
  let ops = 0;
  const { data: acc, error: accErr } = await admin().rpc('take_mega_ops');
  if (accErr) console.error(`take_mega_ops: ${accErr.message}`);
  for (const a of (acc ?? []) as { name: string }[]) {
    try { if ((await post(CHANNELS.ops, megaOpsText(a.name))).ok) ops++; }
    catch (e) { console.error(`mega ops: ${(e as Error).message}`); }
  }
  // People Zuhayr invited to Slack (0049): link them once they've joined.
  const token = Deno.env.get('SLACK_BOT_TOKEN');
  const linked = token ? await linkInvitedSlack(admin(), slackLookup(token)) : 0;
  return `notifications ${total}, pushed ${pushed}, slack ${slacked}${ops ? `, mega ops ${ops}` : ''}${linked ? `, slack linked ${linked}` : ''}`;
}
