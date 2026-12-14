// Zuhayr's onboarding rows on Home (0049, onboarding_asks()): one per person per step that
// needs him. Owner only; everyone else gets []. No money: pay_rate only says there is none.
import { supabase } from './supabase';

export type AskKind = 'claim' | 'mega_share' | 'mega_remove' | 'slack' | 'skills' | 'contract' | 'w9' | 'shadowed' | 'pay_rate';
export interface Ask { kind: AskKind; person_id: string; name: string; ref: string | null; email: string | null; phone: string | null; since: string | null; note: string | null }

/** Where Zuhayr invites people to the Slack workspace. */
export const SLACK_INVITES = 'https://ninety9-studios.slack.com/admin/invites';

/** The rows, or null when they didn't load (then Home shows the plain "sign-ins to approve"
 *  count as before, so a claim is never hidden). */
export async function onboardingAsks(): Promise<Ask[] | null> {
  const { data, error } = await supabase.rpc('onboarding_asks');
  return error ? null : ((data as Ask[]) ?? []);
}

/** Invited to Slack (and its Undo). */
export async function markSlackInvited(pid: string, on: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('onboarding_mark', { pid, what: 'slack_invited', flag: on });
  return error ? "That didn't go through. Try again." : null;
}
