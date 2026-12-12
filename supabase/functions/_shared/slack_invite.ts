// Slack auto-link for people Zuhayr marked "Invited" on Home (0049). Every notify-send run
// (and the 5-minute notion-sync backup) asks slack_invite_waiting() for up to 20 people, looks
// each email up in Slack (users.lookupByEmail, same users:read.email scope slack-actions uses),
// and links the first match through slack_person_by_email() (0013). Once slack_id is set the
// "Invite to Slack" row is gone from Zuhayr's Home and the Slack onboarding step is done.

/** The service-role client (admin()), or a fake with the same rpc(). */
// deno-lint-ignore no-explicit-any
type Db = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };
/** Slack user id for an email, or null (not in the workspace yet). */
export type Lookup = (email: string) => Promise<string | null>;

/** users.lookupByEmail is a read method: form/GET arguments, not a JSON body. */
export function slackLookup(token: string, fetcher: typeof fetch = fetch): Lookup {
  return async (email) => {
    const res = await fetcher(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(email)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const j = await res.json().catch(() => null);
    return j?.ok && j.user?.id && !j.user.deleted && !j.user.is_bot ? String(j.user.id) : null;
  };
}

/** Link whoever has joined. Returns how many were linked. Never throws. */
export async function linkInvitedSlack(db: Db, lookup: Lookup): Promise<number> {
  const { data, error } = await db.rpc('slack_invite_waiting');
  if (error) { console.error(`slack_invite_waiting: ${error.message}`); return 0; }
  let linked = 0;
  for (const p of (data ?? []) as { person_id: string; emails: string[] }[]) {
    for (const email of p.emails ?? []) {
      try {
        const user = await lookup(email);
        if (!user) continue;
        const { data: hit } = await db.rpc('slack_person_by_email', { slack_user: user, slack_email: email });
        if ((hit as unknown[] | null)?.length) { linked++; break; }
      } catch (e) { console.error(`slack lookup: ${(e as Error).message}`); }
    }
  }
  return linked;
}
