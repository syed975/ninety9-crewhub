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
