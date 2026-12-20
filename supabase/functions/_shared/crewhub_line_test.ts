// deno test: when the Shoots page's CrewHub line is written again (F64).
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { lineNeedsWrite, lineText } from './crewhub_line.ts';
import { crewhubSummary } from './mapping.ts';

Deno.test('F64: unassign rewrites a stale "taken" line', () => {
  const before = crewhubSummary([{ part: 'shoot', status: 'grabbed', person: 'Fixture' }], 0);
  const after = crewhubSummary([{ part: 'shoot', status: 'open', person: null }], 0);
  assertEquals(before, 'CrewHub · Shoot: Fixture (taken)');
  assertEquals(after, 'CrewHub · Shoot: open');
  // The page still shows the old line: write. Same line: skip.
  assertEquals(lineNeedsWrite(after, before), true);
  assertEquals(lineNeedsWrite(after, after), false);
  // A page Slate made still has its key line, or nothing at all: write.
  assertEquals(lineNeedsWrite(after, 'CrewHub · new from Slate · slate:00000000-0000-0000-0000-000000000001'), true);
  assertEquals(lineNeedsWrite(after, null), true);
  // Spaces Notion trims and the 1,900-character cap never cause a write loop.
  assertEquals(lineNeedsWrite(after, after + '  '), false);
  const long = 'CrewHub · ' + 'x'.repeat(2500);
  assertEquals(lineNeedsWrite(long, lineText(long)), false);
});
