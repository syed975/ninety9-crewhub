// The Office sync itself (0025), as a function so it can be tested without a database
// (tests/brain/sync_test.ts passes a fake `query`). The CLI is scripts/brain-sync.mjs.
//
// One run:
//   0. Cheap check: hash(brain commit + Central day [+ prod ticks + answers]). When every target
//      already stores that hash (brain_snapshot.input_hash), stop: no DB write, no brain write.
//   1. Build the snapshot from the brain checkout (brain-snapshot.mjs) and check its shape
//      (a broken snapshot stops the run before anything is written).
//   2. Write-back, ONLY when answers come from prod (target "prod" or "both"). Staging is a test
//      database (automated tests, seeded fake data): with target "staging" nothing is read from
//      office_task_done / office_answers and NOTHING is written to the brain.
//      From prod it writes only:
//        .tools/state/crewhub-task-done.json, .tools/state/crewhub-answers.json (when content changed)
//        .tools/state/crewhub-paygot.json  ("Got it" taps on deals, 0034; Deal Desk marks them paid)
//        .tools/state/crewhub-todos.json   (Zuhayr's personal to-dos from Command, 0034)
//        Handoffs/<date> Slate <kind> <short> (<Agent>).md  (Sales desk commands, 0039: new files only,
//                                                 one per queued agent_commands row, to that agent;
//                                                 a file lost before its commit is written again)
//      and in the database: agent_commands → exported (with the path), → done once the agent set
//      `status: done` in that note.
//        Handoffs/<date> Zuhayr answered <...> via CrewHub.md (new files only, one per new/changed answer,
//                                                             to Chief of Staff; never overwritten)
//      It never edits or deletes any other brain file.
//   3. Upsert brain_snapshot id = 1 (with the hash) on each target.
//   4. Booking proposals (0052, brain-bookings.mjs): Deal Desk rows (Closer/Deals.md, open Deal
//      update handoffs) to each target; the outside scanner's Messages rows
//      (.tools/state/booking-proposals.json) to prod only (real people's words). Through
//      booking_proposals_import(), which checks every row. A failure here never fails the run.
//   5. Agent feed (0054, brain-feed.mjs), prod only (write-back runs): every Inbox/Slate/*.json
//      report → agent_feed_import(), then the files move to Inbox/Slate/done/<day>/ (bad JSON to
//      Inbox/Slate/failed/<day>/). Files only move after the import worked. Never deleted.
//   6. F38 (0056), prod only, each behind its Autopilot switch:
//        .tools/state/followups-due.json  (S4: Leads due a follow-up, grouped by agent; no money)
//        team last-log (S5): the newest "## <Role>, <time>" section per role in today's and
//        yesterday's Logs/ → one status row per role through agent_feed_import().
//   7. F43 (0059), prod only: .tools/state/agent-queues.json (brain-queues.mjs): per agent its
//      queued Slate commands, due follow-ups and pipeline cards where it has the next move.
//   8. F52 (0065), prod only: .tools/state/crewhub-decisions.json, Zuhayr's answers from Remote →
//      Decisions (remote_decisions_export). And cockpit presses reach agents as 'remote' handoffs (from: Zuhayr (via Remote),
//      with remote_id). The Remote helper's answers come in through remoteOnce() (step 11).
//   9. F55 (0067), prod only, when o.git is given: Inbox/Slate/*.json at every claude/* branch tip (the
//      runner can only push there; brain-branches.mjs) → feed_branch_import(), once per git blob sha.
//      Read only: nothing is moved, written or pushed on those branches. Their shas are in the hash,
//      so a new runner file starts a run even when main didn't change.
//  10. F57 (0068), prod only: .tools/state/calendar-sync.json (brain-calendar.mjs) = cal_events(60), confirmed
//      shoots + Zuhayr's meetings for the hourly Remote helper's Google Calendar step. In the hash, so a
//      schedule change starts a run.
//  12. F65 (0077): health_beat('brain_sync') on every run that got this far (the "nothing new" ones
//      too) and, from prod, health_beat('calendar_export', <calendar-sync.json as_of>). Slate's health
//      check reads these. Never fails the run.
//  11. F59 (0070): the Remote helper's files (Inbox/Slate/remote-*.json) and .tools/state/remote-queue.json
//      are NOT handled here any more: remoteOnce() (below, the light run in remote-sync.yml) does both,
//      every 15 minutes and on each press. (The queue query here asked for a `label` column that doesn't
//      exist, which failed every prod run since F54.)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { buildSnapshot, centralDay, frontMatter, lastLogs, validateSnapshot, TZ } from './brain-snapshot.mjs';
import { followupsFile, logDays, teamStatusRows } from './brain-team.mjs';
import { brainBookings } from './brain-bookings.mjs';
import { isRemoteFile, moveOut, readInbox } from './brain-feed.mjs';
import { agentRows, isAgentFile } from './brain-agents.mjs';
import { queuesFile } from './brain-queues.mjs';
import { listBranchFiles, readBranchFiles } from './brain-branches.mjs';
import { calendarFile } from './brain-calendar.mjs';

export const TARGETS = ['staging', 'prod', 'both'];

/** Which databases get the snapshot, and whether Zuhayr's ticks/answers go back to the brain. */
export function plan(target) {
  if (!TARGETS.includes(target)) throw new Error(`Unknown target: ${target} (staging, prod or both)`);
  return {
    targets: target === 'both' ? ['staging', 'prod'] : [target],
    // Only real answers (prod) may reach the brain. Staging never does.
    writeBackFrom: target === 'staging' ? null : 'prod',
  };
}

/** Dollar-quoted SQL literal with a random tag that can't appear in the text. */
function lit(s) {
  let tag;
  do tag = 'bs' + randomBytes(6).toString('hex'); while (s.includes(tag));
  return `$${tag}$${s}$${tag}$`;
}
// Timestamps as plain UTC ISO strings (to the second), so they compare equal run to run.
const iso = (col) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
async function readJson(path) { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; } }

/** F65 (0077): tell Slate this run worked, and how old calendar-sync.json is (prod). Never throws. */
async function healthBeat(brain, query, targets, writeBackFrom, log) {
  for (const t of targets) {
    try {
      const [has] = await query(t, `select to_regproc('public.health_beat') is not null as ok`);
      if (!has?.ok) continue;
      let sql = `select public.health_beat('brain_sync')`;
      if (t === writeBackFrom) {
        const asOf = (await readJson(join(brain, '.tools', 'state', 'calendar-sync.json')))?.as_of;
        if (asOf && !isNaN(Date.parse(asOf))) sql += `; select public.health_beat('calendar_export', '${new Date(asOf).toISOString()}'::timestamptz)`;
      }
      await query(t, sql + ';');
    } catch (e) { log(`health beat skipped on ${t}: ${e.message}`); }
  }
}

// ---------------------------------------------------------------- Sales desk commands (0039)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The only handoff paths a command may have (also checked by the workflow before commit). */
export const COMMAND_PATH = /^Handoffs\/\d{4}-\d{2}-\d{2} Slate (command|outreach|finalize|remote) [^/]+\)\.md$/;
const fileSafe = (s, n) => String(s ?? '').replace(/[^A-Za-z0-9 ,.'&-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n).trim();

/** The note an agent receives for one agent_commands row. */
export function commandNote(c, stamp) {
  const day = centralDay(new Date(c.created_at));
  const agent = fileSafe(c.agent, 60);
  const lead = c.lead ? (c.lead_url && /^https:\/\//.test(c.lead_url) ? `[${oneLine(c.lead)}](${c.lead_url})` : oneLine(c.lead)) : null;
  const title = c.kind === 'outreach' ? `Outreach push now (Zuhayr)`
    : c.kind === 'finalize' ? `Finalized in Slate: ${oneLine(c.lead || 'deal')}`
    : c.kind === 'remote' ? `Zuhayr (Remote): ${oneLine(c.body).slice(0, 80)}`
    : `Zuhayr: ${oneLine(c.body).slice(0, 80)}`;
  // 0065: a cockpit press. The agent puts this id in its status report (data.command_id) so the
  // button on Zuhayr's phone shows its steps and result.
  const remote = c.kind === 'remote' && UUID.test(String(c.remote_id ?? '')) ? c.remote_id : null;
  return `---
to: ${agent}
from: Zuhayr (via ${c.kind === 'remote' ? 'Remote' : 'Slate'})
status: open
date: ${day}
due: ${day}
type: slate-${c.kind}
urgent: ${c.urgent ? 'yes' : 'no'}
slate_id: ${c.id}
${remote ? `remote_id: ${remote}\n` : ''}---
**To:** [[Roles/${agent}]] · **From:** Zuhayr (${c.kind === 'remote' ? 'Slate → Remote' : 'Slate → Sales desk'})

# ${title}

${String(c.body).trim()}

${[lead ? `- **Lead:** ${lead}` : null, `- **Sent:** ${stamp} Central`, c.urgent ? '- **Urgent:** yes. Do this first on your next run.' : null].filter(Boolean).join('\n')}

${remote ? `When you report to Slate (Inbox/Slate/, Systems/Agent feed.md), put \`"data": {"command_id": "${remote}", "status": "done", "result": "one line"}\` in your status report so the button on Zuhayr's phone turns green.\n\n` : ''}When it's done, set \`status: done\` here. Slate shows it as done after the next sync.
`;
}

/** Handoffs/<day> Slate <kind> <short> (<Agent>)[ n].md */
export function commandPath(c, n = 1) {
  const day = centralDay(new Date(c.created_at));
  const short = fileSafe(c.lead || c.body, 40) || 'note';
  return `Handoffs/${day} Slate ${c.kind} ${short}${n > 1 ? ' ' + n : ''} (${fileSafe(c.agent, 60)}).md`;
}

/**
 * @param {{ brain: string, sha: string, target: string, query: (project: string, sql: string) => Promise<any[]>,
 *           now?: Date, log?: (s: string) => void, git?: (args: string[]) => string }} o
 * @returns {Promise<{ skipped: boolean, changed: string[], snapshotTo: string[], writeBack: boolean }>}
 */
export async function syncOnce(o) {
  const { brain, sha, query } = o;
  const now = o.now ?? new Date();
  const log = o.log ?? console.log;
  const { targets, writeBackFrom } = plan(o.target);
  if (sha && !/^[0-9a-f]{7,40}$/.test(sha)) throw new Error('sha must be a git commit hash');

  // ------------------------------------------------------------ 0. anything new?
  let ticks = [];
  let answers = [];
  let paygot = [];
  let todos = [];
  let commands = [];
  let ccTables = false;
  let f38 = null; // 0056: { fuOn, logOn, followups } from prod, null before 0056
  let queues = null; // 0059: agent_queues_export() from prod, null before 0059
  let decided = null; // 0065: remote_decisions_export() from prod, null before 0065
  let calendar = null; // F57: cal_events(60) from prod, null before 0068

  if (writeBackFrom) {
    const [row] = await query(writeBackFrom, `select
      (select coalesce(json_agg(json_build_object('task_key', task_key, 'title', title, 'done', done, 'done_at', ${iso('done_at')}) order by task_key), '[]')
         from public.office_task_done) as ticks,
      (select coalesce(json_agg(json_build_object('decision_key', decision_key, 'decision', decision, 'answer', answer, 'answered_at', ${iso('answered_at')}) order by decision_key), '[]')
         from public.office_answers) as answers`);
    ticks = row?.ticks ?? [];
    answers = row?.answers ?? [];
    // 0034 tables. A database that hasn't run 0034 yet has neither table: skip them.
    const [has] = await query(writeBackFrom, `select to_regclass('public.deal_paid_marks') is not null and to_regclass('public.office_todos') is not null as ok`);
    ccTables = Boolean(has?.ok);
    if (ccTables) {
      const [cc] = await query(writeBackFrom, `select
        (select coalesce(json_agg(json_build_object('lead_id', lead_id, 'deal', deal, 'pay_status', pay_status, 'amount', amount, 'url', url, 'marked_at', ${iso('marked_at')},
                                                    'notion_written_at', to_jsonb(m) ->> 'notion_at') order by lead_id), '[]')
           from public.deal_paid_marks m) as paygot,
        (select coalesce(json_agg(json_build_object('key', 'todo:' || t.id, 'title', t.title, 'created_at', ${iso('t.created_at')},
                                                    'done', coalesce(d.done, false)) order by t.created_at), '[]')
           from public.office_todos t left join public.office_task_done d on d.task_key = 'todo:' || t.id) as todos`);
      paygot = cc?.paygot ?? [];
      todos = cc?.todos ?? [];
    }
    // 0039 Sales desk commands still on their way (queued) or waiting for the agent (exported).
    const [hasCmd] = await query(writeBackFrom, `select to_regclass('public.agent_commands') is not null as ok`);
    if (hasCmd?.ok) {
      const [r] = await query(writeBackFrom, `select coalesce(json_agg(json_build_object('id', c.id, 'agent', a.name, 'kind', c.kind,
          'body', c.body, 'urgent', c.urgent, 'status', c.status, 'path', c.handoff_path, 'created_at', ${iso('c.created_at')},
          'remote_id', to_jsonb(c) ->> 'remote_id',
          'lead', l.business, 'lead_url', l.url) order by c.created_at), '[]') as cmds
        from public.agent_commands c join public.sales_agents a on a.id = c.agent_id
        left join public.leads_mirror l on l.notion_id = c.lead_notion_id
        where c.status in ('queued', 'exported')`);
      commands = (r?.cmds ?? []).filter((c) => UUID.test(String(c.id)));
    }
    // 0056: the Autopilot switches for the follow-up list and team last-log, and the list itself.
    const [hasF38] = await query(writeBackFrom, `select to_regproc('public.followups_due') is not null as ok`);
    if (hasF38?.ok) {
      const [r] = await query(writeBackFrom, `select public.ap_on('followup_list') as fu_on, public.ap_on('team_last_log') as log_on,
        (select coalesce(json_agg(json_build_object('agent', f.agent, 'owner_chat', f.owner_chat, 'lead_id', f.lead_id, 'business', f.business,
           'follow_up', f.follow_up, 'days_late', f.days_late, 'stage', f.stage, 'status', f.status, 'deal_stage', f.deal_stage,
           'next_move', f.next_move, 'url', f.url)), '[]') from public.followups_due() f) as followups`);
      f38 = { fuOn: Boolean(r?.fu_on), logOn: Boolean(r?.log_on), followups: r?.followups ?? [] };
    }
    // 0059: each agent's queue.
    const [hasQ] = await query(writeBackFrom, `select to_regproc('public.agent_queues_export') is not null as ok`);
    if (hasQ?.ok) {
      const [r] = await query(writeBackFrom, `select public.agent_queues_export() as q`);
      queues = r?.q ?? {};
    }
    // 0065: Zuhayr's answers to Remote → Decisions.
    const [hasD] = await query(writeBackFrom, `select to_regproc('public.remote_decisions_export') is not null as ok`);
    if (hasD?.ok) {
      const [r] = await query(writeBackFrom, `select public.remote_decisions_export() as d`);
      decided = Array.isArray(r?.d) ? r.d : [];
    }
    // F54's remote-queue.json is written by the light Remote sync now (remoteOnce, F59).
    // F57: confirmed shoots and meetings for Zuhayr's Google Calendar (no money).
    const [hasC] = await query(writeBackFrom, `select to_regproc('public.cal_events') is not null as ok`);
    if (hasC?.ok) {
      const [r] = await query(writeBackFrom, `select public.cal_events(60) as e`);
      calendar = Array.isArray(r?.e) ? r.e : [];
    }
  }
  // F55: runner files on claude/* branches (prod runs only).
  const branchFiles = writeBackFrom && o.git ? listBranchFiles(o.git) : [];
  const inputHash = createHash('sha256').update(JSON.stringify({ sha, day: centralDay(now), writeBackFrom, ticks, answers, paygot, todos,
    commands: commands.map((c) => [c.id, c.status]), f38, queues, decided, calendar,
    // Changes every 2 h, so a quiet day still gets past the hash stop below and refreshes calendar-sync.json.
    calTick: calendar ? Math.floor(now / 7200e3) : null,
    ...(branchFiles.length ? { branch: branchFiles.map((f) => f.sha) } : {}) })).digest('hex');
  const stored = await Promise.all(targets.map(async (t) =>
    (await query(t, 'select input_hash from public.brain_snapshot where id = 1'))[0]?.input_hash ?? null));
  if (sha && stored.every((h) => h === inputHash)) {
    log('Nothing new (same brain commit, day, ticks and answers). No writes.');
    await healthBeat(brain, query, targets, writeBackFrom, log);
    return { skipped: true, changed: [], snapshotTo: [], writeBack: !!writeBackFrom };
  }

  // ------------------------------------------------------------ 1. snapshot
  const snap = await buildSnapshot(brain, now);
  const problems = validateSnapshot(snap);
  if (problems.length) throw new Error('Snapshot shape is wrong, nothing written:\n- ' + problems.slice(0, 20).join('\n- '));
  log(`snapshot: ${snap.tasks.zuhayr.length} Zuhayr tasks, ${snap.tasks.claude.length} Claude tasks, ` +
    `${snap.decisions.length} decisions, ${snap.handoffs.length} open handoffs, ${snap.chats.length} chats`);

  // ------------------------------------------------------------ 2. write-back (prod only)
  const changed = [];
  if (writeBackFrom) {
    // maxAgeH: rewrite an unchanged file once its as_of is this old (the reader skips stale files).
    const writeIfChanged = async (rel, obj, maxAgeH = Infinity) => {
      const old = await readJson(join(brain, rel));
      const fresh = !(now - new Date(old?.as_of ?? 0) >= maxAgeH * 3600e3);
      if (old && fresh && JSON.stringify({ ...old, as_of: null }) === JSON.stringify({ ...obj, as_of: null })) return;
      await mkdir(join(brain, '.tools', 'state'), { recursive: true });
      await writeFile(join(brain, rel), JSON.stringify(obj, null, 2) + '\n');
      changed.push(rel);
    };
    const stamp = (at) => new Date(at).toLocaleString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const writeHandoff = async (a) => {
      const day = centralDay(new Date(a.answered_at));
      const short = String(a.decision || a.decision_key).replace(/[^A-Za-z0-9 ,.'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
      const body = `---
to: Chief of Staff
from: CrewHub
status: open
due: ${day}
---
**To:** [[Roles/Chief of Staff]] · **From:** CrewHub (Zuhayr, Office → Decisions)

# Zuhayr answered ${oneLine(a.decision || a.decision_key)}: ${oneLine(a.answer)} via CrewHub

- **Decision id:** \`${a.decision_key}\` (dash_inputs.json decisions)
- **Answer:** ${oneLine(a.answer)}
- **When:** ${stamp(a.answered_at)} Central

Act on it like an ADM answer: route it to the chat that owns it, take it off Today.md, then set status: done. Also in \`.tools/state/crewhub-answers.json\`.
`;
      for (let n = 1; n < 50; n++) { // never overwrite: pick a free name
        const rel = `Handoffs/${day} Zuhayr answered ${short}${n > 1 ? ' ' + n : ''} via CrewHub.md`;
        try {
          await writeFile(join(brain, rel), body, { flag: 'wx' });
          changed.push(rel);
          return rel.slice('Handoffs/'.length, -3);
        } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
      throw new Error('No free Handoffs file name for ' + a.decision_key);
    };

    await writeIfChanged('.tools/state/crewhub-task-done.json', {
      as_of: now.toISOString(),
      source: 'CrewHub prod',
      note: 'Written by CrewHub (scripts/brain-sync.mjs) from Office → Today, live app only. key = the task key in the brain snapshot (handoff:<file>, needs:<hash>, task:<id>).',
      done: ticks.filter((r) => r.done).map((r) => ({ key: r.task_key, title: r.title, done_at: r.done_at })),
      undone: ticks.filter((r) => !r.done).map((r) => ({ key: r.task_key, title: r.title, at: r.done_at })),
    });

    const ANSWERS = '.tools/state/crewhub-answers.json';
    const prevBy = new Map(((await readJson(join(brain, ANSWERS)))?.answers ?? []).map((a) => [a.key, a]));
    const out = [];
    for (const a of answers) {
      const p = prevBy.get(a.decision_key);
      if (p && p.answer === a.answer && p.answered_at === a.answered_at) { out.push(p); continue; }
      out.push({ key: a.decision_key, decision: a.decision, answer: a.answer, answered_at: a.answered_at, handoff: await writeHandoff(a) });
    }
    if (ccTables) await writeIfChanged('.tools/state/crewhub-paygot.json', {
      as_of: now.toISOString(),
      source: 'CrewHub prod',
      note: 'Written by CrewHub (scripts/brain-sync.mjs) from Command → Deals, live app only. Each row = Zuhayr tapped "Got it": the money for that Leads page landed. Since 0046 Slate writes Pay status, Collected and Paid on to Notion itself: notion_written_at set = already done, nothing for Deal Desk to do. Only a row with notion_written_at null for more than 15 minutes still needs Deal Desk. Rows go away once Notion shows it paid (Slate-written rows after 2 days).',
      marks: paygot,
    });
    if (ccTables) await writeIfChanged('.tools/state/crewhub-todos.json', {
      as_of: now.toISOString(),
      source: 'CrewHub prod',
      note: 'Written by CrewHub (scripts/brain-sync.mjs): Zuhayr\'s personal to-dos added in Command → You. done = ticked in the app.',
      todos,
    });

    // Sales desk commands → new handoff notes; notes the agent closed → done.
    const sql = [];
    for (const c of commands) {
      if (c.status === 'queued') {
        let rel = null;
        for (let n = 1; n < 50 && !rel; n++) { // never overwrite: pick a free name
          const p = commandPath(c, n);
          try { await writeFile(join(brain, p), commandNote(c, stamp(c.created_at)), { flag: 'wx' }); rel = p; } catch (e) { if (e.code !== 'EEXIST') throw e; }
        }
        if (!rel) throw new Error('No free Handoffs file name for command ' + c.id);
        changed.push(rel);
        sql.push(`update public.agent_commands set status = 'exported', exported_at = now(), handoff_path = ${lit(rel)} where id = '${c.id}' and status = 'queued'`);
      } else if (c.status === 'exported' && COMMAND_PATH.test(String(c.path ?? ''))) {
        let text = null;
        try { text = await readFile(join(brain, c.path), 'utf8'); } catch { /* missing */ }
        if (text == null) { // the commit after the last export didn't land: write it again
          await writeFile(join(brain, c.path), commandNote(c, stamp(c.created_at)));
          changed.push(c.path);
        } else if ((frontMatter(text).fm.status || '').toLowerCase() === 'done') {
          sql.push(`update public.agent_commands set status = 'done', done_at = now() where id = '${c.id}' and status = 'exported'`);
        }
      }
    }
    if (sql.length) {
      await query(writeBackFrom, sql.join(';\n') + ';');
      log(`commands: ${sql.length} updated`);
    }

    // S4 (0056): the follow-up list the sales chats read (an "off" file when switched off).
    if (f38) {
      const before = changed.length;
      await writeIfChanged('.tools/state/followups-due.json', followupsFile(f38.followups, now, f38.fuOn));
      if (f38.fuOn) await query(writeBackFrom, `select public.autopilot_ran('followup_list', ${lit(`${f38.followups.length} due${changed.length > before ? ', file written' : ''}`)})`);
    }
    // F43 (0059): one queue file every agent reads at the start of its run.
    if (queues) await writeIfChanged('.tools/state/agent-queues.json', queuesFile(queues));
    // F52 (0065): Zuhayr's answers from Remote → Decisions (last 30 days). The Remote runner also
    // hands each one to the chat that asked; this file is the record any chat can read.
    if (decided) await writeIfChanged('.tools/state/crewhub-decisions.json', {
      as_of: now.toISOString(),
      source: 'CrewHub prod',
      note: 'Written by Slate (scripts/brain-sync.mjs) from Remote → Decisions, live app only. key: rep:<agent report id> (an agent task with options), adm:<dash_inputs decision id>, brain:<snapshot task key> (Needs Zuhayr item or handoff). choice = what Zuhayr tapped.',
      decisions: decided.slice(-200).map((d) => ({ id: d.id, key: oneLine(d.key), question: oneLine(d.question), choice: oneLine(d.choice), agent: oneLine(d.agent), status: d.status, at: d.at })),
    });

    // F57: the Remote helper's Google Calendar list.
    if (calendar) await writeIfChanged('.tools/state/calendar-sync.json', calendarFile(calendar, now), 2); // the Remote helper skips it after 6 h

    await writeIfChanged(ANSWERS, {
      as_of: now.toISOString(),
      source: 'CrewHub prod',
      note: 'Written by CrewHub (scripts/brain-sync.mjs) from Office → Decisions, live app only. key = the decisions row id in dash_inputs.json. Each new answer also gets a Handoffs note to Chief of Staff.',
      answers: out,
    });
  } else {
    log('Target is staging (test data): nothing is written to the brain.');
  }

  // ------------------------------------------------------------ 3. the snapshot row
  const upsert = `insert into public.brain_snapshot (id, data, brain_sha, input_hash, synced_at)
values (1, ${lit(JSON.stringify(snap))}::jsonb, ${sha ? `'${sha}'` : 'null'}, '${inputHash}', now())
on conflict (id) do update set data = excluded.data, brain_sha = excluded.brain_sha, input_hash = excluded.input_hash, synced_at = now();`;
  for (const t of targets) {
    await query(t, upsert);
    log(`${t}: snapshot written`);
  }
  // ------------------------------------------------------------ 4. booking proposals
  try {
    const b = await brainBookings(brain, now);
    for (const t of targets) {
      const [has] = await query(t, `select to_regclass('public.booking_proposals') is not null as ok`);
      if (!has?.ok) continue;
      const rows = t === writeBackFrom ? [...b.deals, ...b.messages] : b.deals;
      if (!rows.length) continue;
      const [r] = await query(t, `select public.booking_proposals_import(${lit(JSON.stringify(rows))}::jsonb) as n`);
      log(`${t}: booking proposals ${r?.n ?? 0} new of ${rows.length}`);
    }
  } catch (e) { log(`booking proposals skipped: ${e.message}`); }

  // ------------------------------------------------------------ 5. agent feed (prod only)
  if (writeBackFrom) {
    try {
      const inbox = await readInbox(brain, (n) => !isRemoteFile(n)); // remote-*.json: remoteOnce (F59)
      if (inbox.good.length || inbox.bad.length) {
        const [has] = await query(writeBackFrom, `select to_regproc('public.agent_feed_import') is not null as ok`);
        if (!has?.ok) log('agent feed: agent_feed_import not on this database yet, files left in place');
        else {
          if (inbox.rows.length) {
            const [r] = await query(writeBackFrom, `select public.agent_feed_import(${lit(JSON.stringify(inbox.rows))}::jsonb) as r`);
            log(`agent feed: ${JSON.stringify(r?.r ?? {})}`);
          }
          changed.push(...await moveOut(brain, inbox.good, 'done', now), ...await moveOut(brain, inbox.bad, 'failed', now));
          if (inbox.bad.length) log(`agent feed: not JSON, moved to failed: ${inbox.bad.join(', ')}`);
        }
      }
    } catch (e) { log(`agent feed skipped: ${e.message}`); }
  }

  // ------------------------------------------------------------ 9. runner files on claude/* branches (prod only, 0067)
  if (writeBackFrom && branchFiles.length) {
    try {
      const [has] = await query(writeBackFrom, `select to_regproc('public.feed_branch_import') is not null as ok`);
      if (has?.ok) {
        const [s] = await query(writeBackFrom, `select public.feed_branch_seen(${lit(JSON.stringify(branchFiles.map((f) => f.sha)))}::jsonb) as s`);
        const seen = new Set(Array.isArray(s?.s) ? s.s : []);
        const fresh = readBranchFiles(o.git, branchFiles.filter((f) => !seen.has(f.sha)));
        // Batches of at most 200 rows (what agent_feed_import takes), so nothing waits for a run that won't come.
        for (let i = 0; i < fresh.length;) {
          const batch = [];
          let n = 0;
          while (i < fresh.length && batch.length < 50 && (batch.length === 0 || n + fresh[i].rows.length <= 200)) {
            n += fresh[i].rows.length; batch.push({ ...fresh[i], rows: fresh[i].rows.slice(0, 200) }); i++;
          }
          const [r] = await query(writeBackFrom, `select public.feed_branch_import(${lit(JSON.stringify(batch))}::jsonb) as r`);
          log(`branch feed: ${JSON.stringify(r?.r ?? {})}`);
        }
      }
    } catch (e) { log(`branch feed skipped: ${e.message}`); }
  }

  // ------------------------------------------------------------ 6. team last-log (prod only, 0056)
  if (writeBackFrom && f38?.logOn) {
    try {
      const rows = teamStatusRows(await lastLogs(brain, logDays(now)));
      if (rows.length) {
        const [r] = await query(writeBackFrom, `select public.agent_feed_import(${lit(JSON.stringify(rows))}::jsonb) as r`);
        await query(writeBackFrom, `select public.autopilot_ran('team_last_log', ${lit(`${rows.length} role(s)`)})`);
        log(`team last-log: ${rows.length} role(s) ${JSON.stringify(r?.r ?? {})}`);
      }
    } catch (e) { log(`team last-log skipped: ${e.message}`); }
  }

  log(changed.length ? 'brain files written:\n' + changed.join('\n') : 'brain: nothing new');
  await healthBeat(brain, query, targets, writeBackFrom, log);
  return { skipped: false, changed, snapshotTo: targets, writeBack: !!writeBackFrom };
}

// ------------------------------------------------------------ F59: the light Remote sync

/**
 * The light run (remote-sync.yml, every 15 minutes and on each Remote press). Prod only (target
 * "prod" or "both"); a staging target does nothing. Touches only:
 *   Inbox/Slate/remote-*.json  the Remote helper's answers and status → agent_feed_import (routes them
 *                              to remote_import), then moved to Inbox/Slate/done|failed/<day>/
 *   .tools/state/remote-queue.json  the open helper presses (remote_queue_export, no money)
 *   Inbox/Slate/agent-*.json   F70: agents' progress files → agent_progress_import (the Agents board),
 *                              then moved to done|failed/<day>/ (left in place before 0082 is applied)
 * The full sync never touches either, so the two can run at the same time.
 * @param {{ brain: string, target: string, query: (project: string, sql: string) => Promise<any[]>, now?: Date, log?: (s: string) => void }} o
 * @returns {Promise<{ changed: string[] }>}
 */
export async function remoteOnce(o) {
  const { brain, query } = o;
  const now = o.now ?? new Date();
  const log = o.log ?? console.log;
  const { writeBackFrom } = plan(o.target);
  const changed = [];
  if (!writeBackFrom) { log('remote: target is staging, nothing to do'); return { changed }; }
  const [has] = await query(writeBackFrom, `select to_regproc('public.remote_queue_export') is not null as ok`);
  if (!has?.ok) { log('remote: remote_queue_export not on this database yet'); return { changed }; }

  // 1. The helper's answers first, so finished presses drop out of the queue below.
  const inbox = await readInbox(brain, (n) => isRemoteFile(n) && !isAgentFile(n));
  if (inbox.rows.length) {
    const [r] = await query(writeBackFrom, `select public.agent_feed_import(${lit(JSON.stringify(inbox.rows))}::jsonb) as r`);
    log(`remote feed: ${JSON.stringify(r?.r ?? {})}`);
  }
  changed.push(...await moveOut(brain, inbox.good, 'done', now), ...await moveOut(brain, inbox.bad, 'failed', now));
  if (inbox.bad.length) log(`remote feed: not JSON, moved to failed: ${inbox.bad.join(', ')}`);

  // 1b. F70: the agents' progress files → the Agents board.
  changed.push(...await agentsOnce(brain, query, writeBackFrom, now, log));

  // 2. The helper's to-do list. Written once there has been a press (or to empty an existing list).
  const [q] = await query(writeBackFrom, `select public.remote_queue_export() as q`);
  const presses = Array.isArray(q?.q) ? q.q : [];
  const rel = '.tools/state/remote-queue.json';
  const old = await readJson(join(brain, rel));
  const file = {
    as_of: now.toISOString(),
    source: 'CrewHub prod',
    note: 'Open Remote presses for the Slate Remote helper (hourly chat, :07 past, 8 AM-11 PM Central). Do each once, then write Inbox/Slate/remote-<id>.json (status running, then done|failed, with steps and result). helper_at = the run Slate told Zuhayr.',
    presses: presses.map((r) => ({ id: r.id, kind: r.kind, target: r.target, label: oneLine(r.label), payload: r.payload ?? {}, status: r.status,
      helper_at: r.helper_at ?? null, created_at: r.created_at })),
  };
  if ((presses.length || old) && !(old && JSON.stringify({ ...old, as_of: null }) === JSON.stringify({ ...file, as_of: null }))) {
    await mkdir(join(brain, '.tools', 'state'), { recursive: true });
    await writeFile(join(brain, rel), JSON.stringify(file, null, 2) + '\n');
    changed.push(rel);
  }
  log(changed.length ? 'brain files written:\n' + changed.join('\n') : 'brain: nothing new');
  return { changed };
}

/** F70: Inbox/Slate/agent-*.json → agent_progress_import(), then out of the inbox. Files stay put on a
 *  database without the function (0082 not applied yet), so nothing is lost. Returns the changed paths. */
export async function agentsOnce(brain, query, project, now, log) {
  const inbox = await readInbox(brain, isAgentFile, agentRows);
  if (!inbox.good.length && !inbox.bad.length) return [];
  const [has] = await query(project, `select to_regproc('public.agent_progress_import') is not null as ok`);
  if (!has?.ok) { log('agent progress: agent_progress_import not on this database yet, files left in place'); return []; }
  if (inbox.rows.length) {
    const [r] = await query(project, `select public.agent_progress_import(${lit(JSON.stringify(inbox.rows))}::jsonb) as r`);
    log(`agent progress: ${JSON.stringify(r?.r ?? {})}`);
  }
  if (inbox.bad.length) log(`agent progress: not JSON, moved to failed: ${inbox.bad.join(', ')}`);
  return [...await moveOut(brain, inbox.good, 'done', now), ...await moveOut(brain, inbox.bad, 'failed', now)];
}
