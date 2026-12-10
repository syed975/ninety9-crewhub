// Claim alerts (0014). Runs in the 5-minute sync and in the claim-alerts function, which a
// database trigger calls the moment a claim is made or decided.
//
//   New pending claim → Zuhayr: Slack DM + Web Push. Marks alerted_at.
//   Claim approved    → the claimant: Web Push, if their phone is subscribed (often not yet;
//                       the waiting screen tells them to come back). Marks decided_alerted_at.
//   Rejected / cancelled → nothing is sent (the person row isn't theirs, so its phones aren't
//                       either). Marked so it isn't looked at again.
//
// Each claim is "taken" with an update ... where alerted_at is null before anything is sent,
// so the trigger call and the 5-minute run can't both send the same alert.
import { admin } from './db.ts';
import { APP_URL, claimAlertText, dm } from './slack.ts';
import { sendPush } from './push.ts';

const BATCH = 20; // per run; more just wait for the next one

/** Set col = now() on this claim if nobody has yet. True when this run got it. */
async function take(id: string, col: 'alerted_at' | 'decided_alerted_at'): Promise<boolean> {
  const { data, error } = await admin().from('name_claims').update({ [col]: new Date().toISOString() })
    .eq('id', id).is(col, null).select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}

export async function claimAlerts(): Promise<string> {
  const db = admin();
  let told = 0, decided = 0;

  // ---- new claims → Zuhayr
  const { data: fresh, error } = await db.from('name_claims').select('id, email, people!person_id(name)')
    .eq('status', 'pending').is('alerted_at', null).order('created_at').limit(BATCH);
  if (error) throw error;
  if (fresh?.length) {
    const { data: owner } = await db.from('people').select('id, slack_id').eq('role', 'owner').eq('active', true).limit(1).maybeSingle();
    for (const c of fresh) {
      if (!(await take(c.id, 'alerted_at'))) continue; // another run has it
      // deno-lint-ignore no-explicit-any
      const name = (c as any).people?.name ?? 'Someone';
      let delivered = false, problem = false;
      if (owner?.slack_id) {
        try { delivered = (await dm(owner.slack_id, claimAlertText(name, c.email))).ok === true; }
        catch (_) { problem = true; } // e.g. SLACK_BOT_TOKEN not set
      }
      if (owner) {
        try {
          const r = await sendPush([owner.id], { title: 'New sign-in to approve', body: `${name} (${c.email || 'no email'})`, url: APP_URL });
          if (r && r.sent > 0) delivered = true;
          if (r && r.failed > 0) problem = true;
        } catch (_) { problem = true; }
      }
      // Nothing got through and something errored: let the next run try again.
      if (!delivered && problem) await db.from('name_claims').update({ alerted_at: null }).eq('id', c.id);
      else told++;
    }
  }

  // ---- decisions → the claimant
  const { data: done, error: dErr } = await db.from('name_claims').select('id, status, person_id')
    .neq('status', 'pending').is('decided_alerted_at', null).order('created_at').limit(BATCH);
  if (dErr) throw dErr;
  for (const c of done ?? []) {
    if (!(await take(c.id, 'decided_alerted_at'))) continue;
    if (c.status === 'approved') {
      // Approval linked their login to person_id, so that person's phones are theirs.
      try { await sendPush([c.person_id], { title: "You're approved", body: 'Open CrewHub to finish setup.', url: APP_URL }); }
      catch (_) { /* best effort: the app shows the result when they open it */ }
    }
    decided++;
  }
  return `claims told ${told}, decided ${decided}`;
}
