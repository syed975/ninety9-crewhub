// slack-actions — Slack interactivity endpoint (the Grab buttons on #tickets posts).
// Set as the Request URL under Interactivity in the CrewHub Slack app.
//
// Buttons (value = ticket id):
//   grab_shoot_edit  → shoot part + its edit part, one person
//   grab_shoot       → shoot part only
//   grab_edit        → edit (or design) part only
// The grab itself is grab_ticket_as() in Postgres, so two people clicking at once can't both win.
// A Slack user CrewHub doesn't know is linked by email when their Slack email matches a person's
// email or their CrewHub login email (0013: slack_person_by_email). Otherwise they get a
// "Link my Slack" button (opens CrewHub /link-slack with a 6-character code) and the code itself
// to type on Me → Link Slack (0012: new_slack_link_code / link_slack).
import { admin, json } from '../_shared/db.ts';
import { linkPrompt, slack, takenBlocks, verifySlack } from '../_shared/slack.ts';
import { slackAllowed } from '../_shared/notify.ts';

const first = (name: string) => name.split(' ')[0];

/**
 * Slack user → CrewHub person. Falls back to the Slack email: matches people.email or the
 * CrewHub login email of a linked person, and saves slack_id for next time (in Postgres).
 */
async function personFor(slackUserId: string): Promise<{ id: string; name: string } | null> {
  const db = admin();
  const { data } = await db.from('people').select('id, name').eq('slack_id', slackUserId).eq('active', true).maybeSingle();
  if (data) return data;
  const info = await slack('users.info', { user: slackUserId });
  const email: string | undefined = info?.user?.profile?.email;
  if (!email) return null;
  const { data: rows } = await db.rpc('slack_person_by_email', { slack_user: slackUserId, slack_email: email });
  return (rows as { id: string; name: string }[] | null)?.[0] ?? null;
}

const ephemeral = (responseUrl: string, text: string, blocks?: unknown[]) =>
  fetch(responseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text, blocks }) });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const raw = await req.text();
  const ok = await verifySlack(
    Deno.env.get('SLACK_SIGNING_SECRET') ?? '',
    req.headers.get('x-slack-request-timestamp'),
    req.headers.get('x-slack-signature'),
    raw,
  );
  if (!ok) return json({ error: 'bad signature' }, 401);

  const payload = JSON.parse(new URLSearchParams(raw).get('payload') ?? '{}');
  const action = payload.actions?.[0];
  if (payload.type !== 'block_actions' || !action) return new Response('', { status: 200 });

  const ticketId: string = action.value;
  const withEdit = action.action_id === 'grab_shoot_edit';
  if (!['grab_shoot_edit', 'grab_shoot', 'grab_edit'].includes(action.action_id)) return new Response('', { status: 200 });

  const person = await personFor(payload.user.id);
  if (!person) {
    const { data: code, error } = await admin().rpc('new_slack_link_code', { slack_user: payload.user.id });
    if (error || !code) await ephemeral(payload.response_url, "Your Slack isn't linked to CrewHub yet. Ask Zuhayr.");
    else { const msg = linkPrompt(code as string); await ephemeral(payload.response_url, msg.text, msg.blocks); }
    return new Response('', { status: 200 });
  }

  const db = admin();
  const { error } = await db.rpc('grab_ticket_as', { person: person.id, ticket: ticketId, with_edit: withEdit });
  if (error) {
    await ephemeral(payload.response_url, `Couldn't grab it: ${error.message}`);
    return new Response('', { status: 200 });
  }

  // Rebuild the post from the database so it shows every part's current state.
  const { data: t } = await db.from('tickets').select('group_id, title').eq('id', ticketId).single();
  const { data: parts } = await db.from('tickets')
    .select('id, part, title, kind, day, due, start_time, end_time, place, est_hours, status, clients(name), people!person_id(name)')
    .eq('group_id', t!.group_id).neq('status', 'cancelled');
  // deno-lint-ignore no-explicit-any
  const lites = (parts ?? []).map((p: any) => ({ ...p, client: p.clients?.name ?? null, person: p.people?.name ? first(p.people.name) : null }));
  const msg = takenBlocks(lites);
  await slack('chat.update', { channel: payload.channel?.id ?? payload.container?.channel_id, ts: payload.message?.ts ?? payload.container?.message_ts, text: `Grabbed by ${first(person.name)}`, blocks: msg.blocks });
  // The in-app "It's yours" comes from the tickets trigger (0021). The DM only if they kept Slack on for grabs.
  if (await slackAllowed(person.id, 'grab')) {
    await slack('chat.postMessage', { channel: payload.user.id, text: `It's yours: ${t!.title}${withEdit ? ' (shoot + edit)' : ''}. Details are on your CrewHub page` });
  }

  // The sweep shouldn't announce this grab a second time.
  await db.from('tickets').update({ grab_announced_at: new Date().toISOString() }).eq('group_id', t!.group_id).eq('person_id', person.id).is('grab_announced_at', null);
  return new Response('', { status: 200 });
});
