// Notification text helpers (no database, no network) so they can be unit tested.
import { APP_URL } from './slack.ts';

export type Kind = 'claim' | 'grab' | 'shoot' | 'reply' | 'hours' | 'edit' | 'board' | 'offer' | 'pay' | 'onboarding' | 'gear' | 'clock' | 'task' | 'upload' | 'delivered' | 'avail' | 'mega' | 'deal' | 'brief' | 'nudge' | 'scorecard'; // deal, brief: Autopilot (0046), owner only; nudge: crew reminders (0079); scorecard: Sunday scorecard (0079), owner only

/**
 * Kinds whose Slack DM is sent from here. grab and shoot already have their own DMs
 * (sync.ts, slack-actions), which check slackAllowed(). hours and pay (0022) never go to Slack (pay
 * status stays in the app), board stays in the app + push, claim is before Slack exists.
 */
export const SLACK_HERE: Kind[] = ['reply', 'edit', 'offer', 'task', 'mega', 'nudge']; // offer: 0020 shoot offers; task: 0036 crew tasks; mega: 0043 MEGA folder steps; nudge: 0079 call time / raws / edit due (scorecard stays off Slack)

/** E2E test accounts on staging (scripts/seed-staging.mjs, e2e/) use @example.test: no push, no Slack for them. */
export const isTestEmail = (email: string | null | undefined): boolean => /@example\.test$/i.test((email ?? '').trim());

/** The app address a notification opens: "/?tab=hub&section=board&n=<id>" (n marks it read). */
export function pushUrl(id: string, link: string | null): string {
  return link ? `/${link}&n=${id}` : `/?n=${id}`;
}

/** Slack text for a notification: title, body and a link into the app. */
export function slackText(title: string, body: string | null, link: string | null): string {
  return `${title}${body ? ': ' + body : ''}. ${APP_URL}/${link ?? ''}`;
}


/** #ops line when someone accepted the Ninety9 Crew folder (0043). Name only, no email. */
export function megaOpsText(name: string): string {
  return `${name} accepted the Ninety9 Crew folder in MEGA.`;
}
