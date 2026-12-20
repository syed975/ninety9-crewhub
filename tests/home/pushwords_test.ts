// deno test — F71: the Turn on notifications card says the right thing per phone.
import { deepStrictEqual as eq, ok } from 'node:assert/strict';
import { nudgeFor } from '../../src/lib/pushwords.ts';

Deno.test('iPhone Safari (not installed): Home Screen hint, button opens the install steps', () => {
  const n = nudgeFor({ ios: true, installed: false, supported: false, blocked: false });
  eq(n.action, 'install');
  ok(n.hint.includes('Home Screen'));
});
Deno.test('installed iPhone or Android: one tap turns it on', () => {
  eq(nudgeFor({ ios: true, installed: true, supported: true, blocked: false }).action, 'turn_on');
  eq(nudgeFor({ ios: false, installed: false, supported: true, blocked: false }).action, 'turn_on');
});
Deno.test('blocked or unsupported: no button, says why', () => {
  eq(nudgeFor({ ios: false, installed: true, supported: true, blocked: true }).action, null);
  eq(nudgeFor({ ios: false, installed: false, supported: false, blocked: false }).action, null);
});
