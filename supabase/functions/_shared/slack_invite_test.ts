import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { linkInvitedSlack, slackLookup } from './slack_invite.ts';

Deno.test('invited people are linked by the first email Slack knows; others wait', async () => {
  const calls: [string, unknown][] = [];
  const rpc = (fn: string, args?: Record<string, unknown>) => {
    calls.push([fn, args]);
    if (fn === 'slack_invite_waiting') return Promise.resolve({ data: [{ person_id: 'a', emails: ['old@x.co', 'new@x.co'] }, { person_id: 'b', emails: ['b@x.co'] }], error: null });
    return Promise.resolve({ data: [{ id: 'a', name: 'A' }], error: null });
  };
  const n = await linkInvitedSlack({ rpc }, (e) => Promise.resolve(e === 'new@x.co' ? 'U0NEW' : null));
  assertEquals(n, 1);
  assertEquals(calls.filter(([f]) => f === 'slack_person_by_email'), [['slack_person_by_email', { slack_user: 'U0NEW', slack_email: 'new@x.co' }]]);
});

Deno.test('lookup: GET with the email, bots and deleted users ignored', async () => {
  let url = '';
  const f = ((u: string) => { url = u; return Promise.resolve(new Response(JSON.stringify({ ok: true, user: { id: 'U1', deleted: false } }))); }) as unknown as typeof fetch;
  assertEquals(await slackLookup('t', f)('a+b@x.co'), 'U1');
  assertEquals(url, 'https://slack.com/api/users.lookupByEmail?email=a%2Bb%40x.co');
  const gone = (() => Promise.resolve(new Response(JSON.stringify({ ok: true, user: { id: 'U2', deleted: true } })))) as unknown as typeof fetch;
  assertEquals(await slackLookup('t', gone)('x@x.co'), null);
  const nf = (() => Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'users_not_found' })))) as unknown as typeof fetch;
  assertEquals(await slackLookup('t', nf)('x@x.co'), null);
});
