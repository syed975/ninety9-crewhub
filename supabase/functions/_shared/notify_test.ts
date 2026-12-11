// deno test: notification links and text (0021).
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { isTestEmail, pushUrl, SLACK_HERE, slackText } from './notify_text.ts';

Deno.test('push url keeps the in-app link and adds the notification id', () => {
  assertEquals(pushUrl('abc', '?tab=hub&section=board'), '/?tab=hub&section=board&n=abc');
  assertEquals(pushUrl('abc', null), '/?n=abc');
});

Deno.test('slack text links into the app', () => {
  assertEquals(slackText('Zuhayr replied', 'On the shelf', '?tab=me&section=requests'),
    'Zuhayr replied: On the shelf. https://crewhub.ninety9studios.com/?tab=me&section=requests');
});

Deno.test('hours never go to Slack', () => {
  assertEquals(SLACK_HERE.includes('hours'), false);
});

Deno.test('shoot offers (0020) get a Slack DM', () => {
  assertEquals(SLACK_HERE.includes('offer'), true);
});

Deno.test('crew tasks (0036) get a Slack DM and open Jobs', async () => {
  const { SLACK_HERE, pushUrl } = await import('./notify_text.ts');
  if (!SLACK_HERE.includes('task')) throw new Error('task not in SLACK_HERE');
  if (pushUrl('n1', '?tab=jobs&section=tasks') !== '/?tab=jobs&section=tasks&n=n1') throw new Error('push url');
});

Deno.test('MEGA folder steps (0043) DM on Slack; #ops line has the name only', async () => {
  const { SLACK_HERE, megaOpsText, slackText } = await import('./notify_text.ts');
  if (!SLACK_HERE.includes('mega')) throw new Error('mega not in SLACK_HERE');
  assertEquals(megaOpsText('Juv'), 'Juv accepted the Ninety9 Crew folder in MEGA.');
  assertEquals(slackText('MEGA folder shared', 'Accept the Ninety9 Crew folder in MEGA, then tap Done in Slate', '?tab=me&section=mega'),
    'MEGA folder shared: Accept the Ninety9 Crew folder in MEGA, then tap Done in Slate. https://crewhub.ninety9studios.com/?tab=me&section=mega');
});

Deno.test('exact links (0051) keep their shoot / item in push and Slack', () => {
  const l = '?tab=schedule&shoot=0b6c1a2e-1f00-4c7e-9a55-5d7f0e3c2b11&section=brief';
  assertEquals(pushUrl('n1', l), '/' + l + '&n=n1');
  assertEquals(slackText('Brief updated', 'ICF dinner: open it to see what changed.', l),
    'Brief updated: ICF dinner: open it to see what changed.. https://crewhub.ninety9studios.com/' + l);
});

Deno.test('E2E test accounts (@example.test) are recognised, real ones are not', () => {
  assertEquals(isTestEmail('e2e-crew1@example.test'), true);
  assertEquals(isTestEmail('E2E-Claim-ab12@Example.Test'), true);
  assertEquals(isTestEmail('syed@ninety9studios.com'), false);
  assertEquals(isTestEmail('someone@example.test.com'), false);
  assertEquals(isTestEmail(null), false);
});
