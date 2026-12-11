// Sync errors that are really setup waiting on Zuhayr (F24). These aren't failures: a secret
// isn't set yet, or a Notion database isn't shared with the app. The header doesn't show them
// as a red "<source> sync error"; Home shows a calm "Needs setup: <what>" row with the fix.
// Anything not matched here is a real failure and stays red.
// The same patterns are in public.sync_is_setup() (0041) for the Settings badge count.

export interface SetupNeed { source: string; what: string; fix: string }

const RULES: { test: RegExp; what: string; fix: string }[] = [
  { test: /GH_DISPATCH_TOKEN is not set/i, what: 'MEGA sorter token',
    fix: 'Add GH_DISPATCH_TOKEN in Supabase → Edge Functions → Secrets (GitHub token, Contents read and write on ninety9-crewhub).' },
  { test: /Leads not shared/i, what: 'Notion Leads',
    fix: 'In Notion, open Leads → ••• → Connections and add the CrewHub connection.' },
  { test: /NOTION_TOKEN is not set/i, what: 'Notion token',
    fix: 'Add NOTION_TOKEN in Supabase → Edge Functions → Secrets.' },
  { test: /SLACK_BOT_TOKEN is not set/i, what: 'Slack bot token',
    fix: 'Add SLACK_BOT_TOKEN in Supabase → Edge Functions → Secrets.' },
];

/** The setup this error is waiting on, or null when it's a real failure. */
export function setupNeed(source: string, error: string | null | undefined): SetupNeed | null {
  if (!error) return null;
  const r = RULES.find((x) => x.test.test(error));
  return r ? { source, what: r.what, fix: r.fix } : null;
}

/** Every distinct setup item in a list of sync_state rows (one per "what"). */
export function setupNeeds(rows: { source: string; error?: string | null; last_error?: string | null }[]): SetupNeed[] {
  const out: SetupNeed[] = [];
  for (const x of rows) {
    const n = setupNeed(x.source, x.error ?? x.last_error);
    if (n && !out.some((o) => o.what === n.what)) out.push(n);
  }
  return out;
}
