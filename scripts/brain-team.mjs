// F38 (0056), the brain-sync parts that replace two Chief of Staff / sales-chat chores:
//   S4  followupsFile()   Leads due a follow-up, grouped by agent → .tools/state/followups-due.json
//                         (prod only), so each sales chat reads one list instead of scanning Notion.
//   S5  teamStatusRows()  the newest "## <Role>, <time>" log section per role (today and
//                         yesterday) → one 'status' row per role for agent_feed_import() (0054).
//                         ref is fixed per role, so each run updates the same row, not a new one.
// Pure, so tests/brain/team_test.ts runs them without a database.
import { centralDay } from './brain-snapshot.mjs';

const cut = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Today and yesterday (Central), the Logs/ files S5 reads. */
export function logDays(now) {
  return [centralDay(new Date(now.getTime() - 864e5)), centralDay(now)];
}

/** lastLogs() result { role: { at, line } } → agent feed envelopes. */
export function teamStatusRows(logs) {
  const out = [];
  for (const [role, log] of Object.entries(logs ?? {})) {
    if (!role || !log?.at) continue;
    const time = new Date(log.at).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
    out.push({ v: 1, agent: cut(role, 60), kind: 'status', title: cut(`Last log ${time}: ${log.line || 'Logged'}`, 200),
      ref: cut(`lastlog:${role}`, 200), at: new Date(log.at).toISOString(), _file: 'Logs' });
  }
  return out.sort((a, b) => a.agent.localeCompare(b.agent));
}

/** followups_due() rows → the file the sales chats read. No money in it. on false = switched off. */
export function followupsFile(rows, now, on = true) {
  const agents = {};
  for (const r of on ? rows ?? [] : []) {
    const a = r.agent || 'Unassigned';
    (agents[a] ??= []).push({ lead_id: r.lead_id, business: r.business, follow_up: r.follow_up, days_late: r.days_late,
      stage: r.stage ?? null, status: r.status ?? null, deal_stage: r.deal_stage ?? null, owner_chat: r.owner_chat ?? null,
      next_move: r.next_move ?? null, url: r.url ?? null });
  }
  return {
    as_of: now.toISOString(),
    day: centralDay(now),
    source: 'CrewHub prod',
    note: on
      ? 'Written by CrewHub (scripts/brain-sync.mjs) from Notion Leads (Next follow-up today or earlier, not Won/Lost), grouped by agent from Owner chat. Read your own list here instead of scanning Notion. Slate never messages a lead; the follow-up itself stays with you.'
      : 'Follow-up list is switched off in Slate → Autopilot. Use Notion Leads.',
    on,
    count: on ? (rows ?? []).length : 0,
    agents,
  };
}
