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
//        Handoffs/<date> Zuhayr answered <...> via CrewHub.md (new files only, one per new/changed answer,
//                                                             to Chief of Staff; never overwritten)
//      It never edits or deletes any other brain file.
//   3. Upsert brain_snapshot id = 1 (with the hash) on each target.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { buildSnapshot, centralDay, validateSnapshot, TZ } from './brain-snapshot.mjs';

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

/**
 * @param {{ brain: string, sha: string, target: string, query: (project: string, sql: string) => Promise<any[]>,
 *           now?: Date, log?: (s: string) => void }} o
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
  let ccTables = false;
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
        (select coalesce(json_agg(json_build_object('lead_id', lead_id, 'deal', deal, 'pay_status', pay_status, 'amount', amount, 'url', url, 'marked_at', ${iso('marked_at')}) order by lead_id), '[]')
           from public.deal_paid_marks) as paygot,
        (select coalesce(json_agg(json_build_object('key', 'todo:' || t.id, 'title', t.title, 'created_at', ${iso('t.created_at')},
                                                    'done', coalesce(d.done, false)) order by t.created_at), '[]')
           from public.office_todos t left join public.office_task_done d on d.task_key = 'todo:' || t.id) as todos`);
      paygot = cc?.paygot ?? [];
      todos = cc?.todos ?? [];
    }
  }
  const inputHash = createHash('sha256').update(JSON.stringify({ sha, day: centralDay(now), writeBackFrom, ticks, answers, paygot, todos })).digest('hex');
  const stored = await Promise.all(targets.map(async (t) =>
    (await query(t, 'select input_hash from public.brain_snapshot where id = 1'))[0]?.input_hash ?? null));
  if (sha && stored.every((h) => h === inputHash)) {
    log('Nothing new (same brain commit, day, ticks and answers). No writes.');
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
    const writeIfChanged = async (rel, obj) => {
      const old = await readJson(join(brain, rel));
      if (old && JSON.stringify({ ...old, as_of: null }) === JSON.stringify({ ...obj, as_of: null })) return;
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
      note: 'Written by CrewHub (scripts/brain-sync.mjs) from Command → Deals, live app only. Each row = Zuhayr tapped "Got it": the money for that Leads page landed. Deal Desk: mark it paid in Notion (Pay status, Collected, Paid on). The row goes away once Notion shows it paid.',
      marks: paygot,
    });
    if (ccTables) await writeIfChanged('.tools/state/crewhub-todos.json', {
      as_of: now.toISOString(),
      source: 'CrewHub prod',
      note: 'Written by CrewHub (scripts/brain-sync.mjs): Zuhayr\'s personal to-dos added in Command → You. done = ticked in the app.',
      todos,
    });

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
  log(changed.length ? 'brain files written:\n' + changed.join('\n') : 'brain: nothing new');
  return { skipped: false, changed, snapshotTo: targets, writeBack: !!writeBackFrom };
}
