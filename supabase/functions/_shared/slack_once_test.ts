// deno test — Slack posts go out once when sweeps overlap (12/13 duplicate #tickets posts), and the
// one-time cleanup only picks our bot's extra copies.
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { pickDuplicates, sendOnce, type SlackMessage, type SlackRes, withLease } from './slack_once.ts';

/** A fake tickets table: posted_at per group, with the same "where posted_at is null" claim. */
function fakeGroup() {
  let postedAt: string | null = null;
  const sent: string[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0)); // let other sweeps interleave
  return {
    sent,
    get postedAt() { return postedAt; },
    deps: (who: string, ok = true) => ({
      claim: async () => { await tick(); if (postedAt !== null) return false; postedAt = who; return true; },
      send: async (): Promise<SlackRes> => { await tick(); sent.push(who); return ok ? { ok: true, channel: 'C', ts: '1.' + who } : { ok: false, error: 'rate_limited' }; },
      release: () => { postedAt = null; return Promise.resolve(); },
    }),
  };
}

Deno.test('sendOnce: five sweeps at the same moment post one copy', async () => {
  const g = fakeGroup();
  const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((w) => sendOnce(g.deps(w))));
  assertEquals(g.sent.length, 1);
  assertEquals(results.filter((r) => r === 'sent').length, 1);
  assertEquals(results.filter((r) => r === 'taken').length, 4);
});

Deno.test('sendOnce: the old read-then-post pattern would have posted five (why it broke)', async () => {
  let postedAt: string | null = null;
  const sent: string[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));
  await Promise.all(['a', 'b', 'c', 'd', 'e'].map(async (w) => {
    const fresh = postedAt === null; // step 1 read
    await tick();                    // Slack call
    if (fresh) { sent.push(w); postedAt = w; }
  }));
  assertEquals(sent.length, 5);
});

Deno.test('sendOnce: Slack refuses → claim given back, next run posts', async () => {
  const g = fakeGroup();
  assertEquals(await sendOnce(g.deps('a', false)), 'failed');
  assertEquals(g.postedAt, null);
  assertEquals(await sendOnce(g.deps('b')), 'sent');
  assertEquals(g.postedAt, 'b');
});

Deno.test('sendOnce: Slack throws → claim given back, error passes on', async () => {
  const g = fakeGroup();
  const d = { ...g.deps('a'), send: () => Promise.reject(new Error('network')) };
  let msg = '';
  try { await sendOnce(d); } catch (e) { msg = (e as Error).message; }
  assertEquals(msg, 'network');
  assertEquals(g.postedAt, null);
});

Deno.test('sendOnce: save gets the post id', async () => {
  const g = fakeGroup();
  let saved = '';
  await sendOnce({ ...g.deps('a'), save: (r) => { saved = r.ts!; return Promise.resolve(); } });
  assertEquals(saved, '1.a');
});

Deno.test('withLease: a second sweep skips while the first holds the lease', async () => {
  let holder: string | null = null;
  const lease = (who: string) => ({
    take: () => Promise.resolve(holder === null || holder === who ? (holder = who, { ok: true }) : { ok: false }),
    drop: () => { if (holder === who) holder = null; return Promise.resolve(); },
  });
  const ran: string[] = [];
  let second: string | null = 'x';
  const first = await withLease(lease('a'), async () => {
    ran.push('a');
    second = await withLease(lease('b'), () => { ran.push('b'); return Promise.resolve('b'); });
    return 'a';
  });
  assertEquals(first, 'a');
  assertEquals(second, null);
  assertEquals(ran, ['a']);
  assertEquals(holder, null); // dropped after
  assertEquals(await withLease(lease('b'), () => Promise.resolve('b')), 'b');
});

Deno.test('withLease: lease functions missing (before 0073) → run anyway, nothing dropped', async () => {
  let dropped = false;
  const out = await withLease({ take: () => Promise.resolve({ ok: false, missing: true }), drop: () => { dropped = true; return Promise.resolve(); } }, () => Promise.resolve(1));
  assertEquals(out, 1);
  assertEquals(dropped, false);
});

Deno.test('withLease: drops the lease when the sweep throws', async () => {
  let dropped = false;
  try {
    await withLease({ take: () => Promise.resolve({ ok: true }), drop: () => { dropped = true; return Promise.resolve(); } }, () => Promise.reject(new Error('boom')));
  } catch (_) { /* expected */ }
  assertEquals(dropped, true);
});

// ---------------------------------------------------------------- dedupe selector

const BOT = 'B0CREWHUB';
const job = (title: string) => [{ type: 'section', text: { type: 'mrkdwn', text: `*${title}*\n*Shoot* · Fri, Dec 19` } }, { type: 'actions', elements: [] }];
const msg = (ts: string, title: string, extra: Partial<SlackMessage> = {}): SlackMessage =>
  ({ ts, bot_id: BOT, text: `New ticket: ${title}`, blocks: job(title), ...extra });

Deno.test('pickDuplicates: keeps the referenced copy, deletes the other bot copies', () => {
  const ms = [msg('100.1', 'ICF Bonfire'), msg('100.2', 'ICF Bonfire'), msg('100.3', 'ICF Bonfire'), msg('100.4', 'ICF Bonfire')];
  const out = pickDuplicates(ms, BOT, new Set(['100.3']));
  assertEquals(out.map((d) => d.ts), ['100.1', '100.2', '100.4']);
});

Deno.test('pickDuplicates: no copy referenced → the oldest stays', () => {
  const ms = [msg('200.3', 'ICF The Connect'), msg('200.1', 'ICF The Connect'), msg('200.2', 'ICF The Connect')];
  assertEquals(pickDuplicates(ms, BOT, new Set()).map((d) => d.ts), ['200.2', '200.3']);
});

Deno.test('pickDuplicates: single posts, human posts and other bots are never picked', () => {
  const ms = [
    msg('300.1', 'ICF Prophetic Storytime'),
    { ts: '300.2', user: 'U123', text: 'New ticket: ICF Prophetic Storytime', blocks: job('ICF Prophetic Storytime') },
    msg('300.3', 'ICF Prophetic Storytime', { bot_id: 'BOTHER' }),
    msg('300.4', 'ICF Jumuah #24'),
  ];
  assertEquals(pickDuplicates(ms, BOT, new Set()), []);
});

Deno.test('pickDuplicates: a copy updated by a Grab still matches by its first block', () => {
  const ms = [
    msg('400.1', 'ICF Jumuah #23', { text: 'Grabbed by Siraj' }),
    msg('400.2', 'ICF Jumuah #23'),
    msg('400.3', 'ICF Jumuah #24'),
    msg('400.4', 'ICF Jumuah #24'),
  ];
  const out = pickDuplicates(ms, BOT, new Set(['400.2', '400.4']));
  assertEquals(out.map((d) => d.ts), ['400.1', '400.3']);
});

Deno.test('pickDuplicates: two referenced copies both stay; empty bot id picks nothing', () => {
  const ms = [msg('500.1', 'A'), msg('500.2', 'A'), msg('500.3', 'A')];
  assertEquals(pickDuplicates(ms, BOT, new Set(['500.1', '500.3'])).map((d) => d.ts), ['500.2']);
  assertEquals(pickDuplicates(ms, '', new Set()), []);
});
