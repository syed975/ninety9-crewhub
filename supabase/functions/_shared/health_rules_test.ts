// deno test — F65 health alerts: the checks, twice-in-a-row, one push per 6 h, fixed push, quiet hours.
import { deepStrictEqual as assertEquals, ok } from 'node:assert/strict';
import { advance, checkAll, expected, waking, type Inputs, type Row } from './health_rules.ts';
import { runHealth } from './health_alerts.ts';

// 2026-12-18 is CST (UTC-6): 18:00Z = noon Central.
const NOON = '2026-12-18T18:00:00.000Z';
const at = (base: string, min: number) => new Date(Date.parse(base) + min * 60e3).toISOString();

function inputs(now: string, over: Partial<Inputs> = {}): Inputs {
  return {
    now,
    notion: { last_ok: at(now, -3), last_error: null },
    brain: { beat_at: at(now, -10) },
    calendar: { as_of: at(now, -30) },
    helper: { status_at: at(now, -20), late: [] },
    slack: [{ at: at(now, -2), ok: true }, { at: at(now, -7), ok: true }],
    scanner: { last_report_at: at(now, -60), active: true, state: 'idle', last_run: at(now, -60), next_run: at(now, 60) },
    agents: [{ name: 'Email Manager', active: true, state: 'idle', last_run: at(now, -120), next_run: at(now, 60) }],
    ...over,
  };
}

Deno.test('all green on a normal day', () => {
  const o = checkAll(inputs(NOON));
  for (const [k, v] of Object.entries(o)) assertEquals([k, v.state], [k, 'ok']);
});

Deno.test('each check goes red on its rule', () => {
  const o = checkAll(inputs(NOON, {
    notion: { last_ok: at(NOON, -25), last_error: null },
    brain: { beat_at: at(NOON, -80) },
    calendar: { as_of: at(NOON, -200) },
    helper: { status_at: at(NOON, -130), late: [] },
    slack: [{ at: at(NOON, -2), ok: false }, { at: at(NOON, -7), ok: false }],
    scanner: { last_report_at: at(NOON, -500), active: true, state: 'idle', last_run: null, next_run: at(NOON, -130) },
    agents: [{ name: 'Email Manager', active: true, state: 'failed', last_run: at(NOON, -60), next_run: at(NOON, 60) },
             { name: 'LinkedIn', active: true, state: 'idle', last_run: at(NOON, -37 * 60), next_run: at(NOON, -60) },
             { name: 'Researcher', active: true, state: 'paused', last_run: at(NOON, -90 * 60) }],
  }));
  for (const [k, v] of Object.entries(o)) assertEquals([k, v.state], [k, 'bad']);
  ok(o.agents.detail!.includes('Email Manager failed') && o.agents.detail!.includes('LinkedIn') && !o.agents.detail!.includes('Researcher'));
});

Deno.test('agents: a stuck run is red (F70)', () => {
  const o = checkAll(inputs(NOON, { agents: [{ name: 'Email Manager', active: true, state: 'running', last_run: at(NOON, -50), stuck: true }] }));
  assertEquals(o.agents.state, 'bad');
  ok(o.agents.detail!.includes('Email Manager stuck'));
});

Deno.test('agents: only scheduled agents count; retired ones are grey (F71)', () => {
  // As on prod 12/20: Audit Builder quiet 2 days (its schedule stopped), Systems Manager never ran,
  // Slack Manager quiet 6 days with no next run. The scheduled Email Manager is fine.
  const live = [
    { name: 'Email Manager', active: true, state: 'idle', last_run: at(NOON, -120), next_run: at(NOON, 60) },
    { name: 'Audit Builder', active: true, state: 'idle', last_run: at(NOON, -48 * 60), next_run: at(NOON, -47 * 60) },
    { name: 'Systems Manager', active: true, state: null, last_run: null, next_run: null },
    { name: 'Slack Manager', active: true, state: 'idle', last_run: at(NOON, -6 * 1440), next_run: null },
  ];
  const o = checkAll(inputs(NOON, { agents: live }));
  assertEquals(o.agents.state, 'ok');
  assertEquals(o.agents.detail, '1 scheduled, all OK · 3 not scheduled');
  // None scheduled: grey, never red.
  const none = checkAll(inputs(NOON, { agents: live.slice(1) }));
  assertEquals([none.agents.state, none.agents.detail], ['unknown', 'No agent scheduled · 3 not scheduled']);
  // A scheduled agent that missed its run is still red; so is a stuck run of an unscheduled one.
  const late = checkAll(inputs(NOON, { agents: [{ ...live[0], last_run: at(NOON, -40 * 60) }, ...live.slice(1)] }));
  assertEquals(late.agents.state, 'bad');
  ok(late.agents.detail!.startsWith('Email Manager quiet') && !late.agents.detail!.includes('Audit'));
  const stuck = checkAll(inputs(NOON, { agents: [{ ...live[2], state: 'running', last_run: at(NOON, -50), stuck: true }] }));
  assertEquals(stuck.agents.state, 'bad');
  // A schedule within the last 36 h still counts (a run that is due or just missed).
  assertEquals(expected({ ...live[0], next_run: at(NOON, -35 * 60) }, Date.parse(NOON)), true);
  assertEquals(expected({ ...live[0], state: 'paused' }, Date.parse(NOON)), false);
});

Deno.test('notion last_error is red at once; a late helper press is red', () => {
  assertEquals(checkAll(inputs(NOON, { notion: { last_ok: at(NOON, -1), last_error: 'Notion 502' } })).notion.state, 'bad');
  assertEquals(checkAll(inputs(NOON, { helper: { status_at: at(NOON, -5), late: [{ label: 'Find Leads', helper_at: at(NOON, -95) }] } })).helper.state, 'bad');
});

Deno.test('slack: errors in one run only, or every other run, stay green', () => {
  const one = checkAll(inputs(NOON, { slack: [{ at: at(NOON, -2), ok: false }, { at: at(NOON, -2.1), ok: false }, { at: at(NOON, -7), ok: true }] }));
  assertEquals(one.slack.state, 'ok');
  const alt = checkAll(inputs(NOON, { slack: [{ at: at(NOON, -2), ok: false }, { at: at(NOON, -7), ok: true }, { at: at(NOON, -12), ok: false }] }));
  assertEquals(alt.slack.state, 'ok');
});

Deno.test('scanner: a report after its run keeps it green; under 2 h late is green', () => {
  assertEquals(checkAll(inputs(NOON, { scanner: { last_report_at: at(NOON, -100), active: true, state: 'idle', last_run: null, next_run: at(NOON, -130) } })).scanner.state, 'ok');
  assertEquals(checkAll(inputs(NOON, { scanner: { last_report_at: null, active: true, state: 'idle', last_run: null, next_run: at(NOON, -100) } })).scanner.state, 'ok');
  assertEquals(checkAll(inputs(NOON, { scanner: null })).scanner.state, 'unknown');
});

Deno.test('quiet hours: overnight staleness is not red, and 7:10 AM counts from 7', () => {
  const night = '2026-12-18T09:00:00.000Z'; // 3 AM Central
  assertEquals(waking(Date.parse(night)), false);
  const o = checkAll(inputs(night, { brain: { beat_at: at(night, -240) }, notion: { last_ok: at(night, -120), last_error: null } }));
  assertEquals([o.brain.state, o.notion.state], ['ok', 'ok']);
  const morning = '2026-12-18T13:10:00.000Z'; // 7:10 AM Central, last run at midnight
  const m = checkAll(inputs(morning, { brain: { beat_at: at(morning, -430) } }));
  assertEquals(m.brain.state, 'ok');
  const late = '2026-12-18T14:30:00.000Z'; // 8:30 AM, still nothing since midnight
  assertEquals(checkAll(inputs(late, { brain: { beat_at: at(late, -510) } })).brain.state, 'bad');
  // Summer time (CDT, UTC-5): 12:10Z = 7:10 AM.
  assertEquals(waking(Date.parse('2026-07-01T12:10:00Z')), true);
  assertEquals(waking(Date.parse('2026-07-01T11:50:00Z')), false);
});

const BAD = { state: 'bad' as const, detail: 'x' };
const OK = { state: 'ok' as const, detail: 'y' };

Deno.test('red once: no push; red twice: push; third time: no double push', () => {
  const a = advance(null, 'notion', BAD, NOON);
  assertEquals(a.push, null);
  const b = advance(a.row, 'notion', BAD, at(NOON, 15));
  assertEquals(b.push, 'bad');
  assertEquals(b.row.since, NOON); // red since the first red run
  const c = advance(b.row, 'notion', BAD, at(NOON, 30));
  assertEquals(c.push, null);
  // Still red 6 h after the push: one reminder.
  let r = c.row;
  for (let m = 45; m < 375; m += 15) { const x = advance(r, 'notion', BAD, at(NOON, m)); assertEquals(x.push, null); r = x.row; }
  assertEquals(advance(r, 'notion', BAD, at(NOON, 375)).push, 'bad');
});

Deno.test('recovery: one fixed push after a broken push, none without one', () => {
  const a = advance(null, 'slack', BAD, NOON).row;
  const b = advance(a, 'slack', BAD, at(NOON, 15)).row;
  const fixed = advance(b, 'slack', OK, at(NOON, 30));
  assertEquals([fixed.push, fixed.row.alerted, fixed.row.fails], ['fixed', false, 0]);
  assertEquals(advance(fixed.row, 'slack', OK, at(NOON, 45)).push, null);
  // Red once then green: no push at all.
  assertEquals(advance(advance(null, 'slack', BAD, NOON).row, 'slack', OK, at(NOON, 15)).push, null);
  // Flaps back within 6 h of the last push: red, but no second broken push.
  const again1 = advance(fixed.row, 'slack', BAD, at(NOON, 60)).row;
  assertEquals(advance(again1, 'slack', BAD, at(NOON, 75)).push, null);
});

Deno.test('quiet hours: no broken push at night, it waits for 7 AM; fixed waits too', () => {
  const n1 = '2026-12-19T07:00:00.000Z'; // 1 AM Central
  let r: Row = advance(null, 'helper', BAD, n1).row;
  for (let m = 15; m < 360; m += 15) { const x = advance(r, 'helper', BAD, at(n1, m)); assertEquals(x.push, null); r = x.row; }
  assertEquals(advance(r, 'helper', BAD, at(n1, 360)).push, 'bad'); // 7:00 AM
  // Pushed at 11 PM, fixed at 2 AM: told at 7 AM.
  const e = '2026-12-19T05:00:00.000Z'; // 11 PM Central
  const p = advance(advance(null, 'brain', BAD, at(e, -15)).row, 'brain', BAD, e);
  assertEquals(p.push, 'bad');
  const quiet = advance(p.row, 'brain', OK, at(e, 180));
  assertEquals([quiet.push, quiet.row.alerted], [null, true]);
  assertEquals(advance(quiet.row, 'brain', OK, at(e, 480)).push, 'fixed');
});

Deno.test('runHealth: one push for several broken checks, saved before pushing, none on the next run', async () => {
  let saved: Row[] = [];
  const pushes: string[] = [];
  const order: string[] = [];
  let now = NOON;
  const broken = () => inputs(now, { brain: { beat_at: at(now, -200) }, slack: [{ at: at(now, -1), ok: false }, { at: at(now, -6), ok: false }] });
  const deps = (f: () => Inputs) => ({
    inputs: () => Promise.resolve(f()), rows: () => Promise.resolve(saved),
    save: (r: Row[]) => { order.push('save'); saved = r; return Promise.resolve(); },
    push: (t: string, b: string) => { order.push('push'); pushes.push(t + ' | ' + b); return Promise.resolve(); },
  });
  await runHealth(deps(broken));
  assertEquals(pushes.length, 0);
  now = at(NOON, 15);
  await runHealth(deps(broken));
  assertEquals(pushes.length, 1);
  ok(pushes[0].startsWith('2 things broken'));
  assertEquals(order.slice(-2), ['save', 'push']);
  now = at(NOON, 30);
  await runHealth(deps(broken));
  assertEquals(pushes.length, 1);
  now = at(NOON, 45);
  const line = await runHealth(deps(() => inputs(now)));
  assertEquals(pushes.length, 2);
  ok(pushes[1].startsWith('Fixed: Brain sync, Slack'));
  assertEquals(line.startsWith('all green'), true);
  assertEquals(saved.length, 7);
});
