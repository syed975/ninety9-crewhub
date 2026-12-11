// deno test: notification links and text (0021).
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { pushUrl, SLACK_HERE, slackText } from './notify_text.ts';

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
