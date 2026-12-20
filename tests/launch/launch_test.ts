// F24: hash deep links (src/lib/deeplink.ts) and setup-vs-failure sync errors (src/lib/syncsetup.ts).
// Run: deno test tests/launch/
import { hashPath, resolveHash } from '../../src/lib/hashroute.ts';
import { setupNeed, setupNeeds } from '../../src/lib/syncsetup.ts';

function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}

const owner = [
  { key: 'home', label: 'Home' }, { key: 'schedule', label: 'Schedule' }, { key: 'deliv', label: 'Deliveries' },
  { key: 'salesdesk', label: 'Sales desk' }, { key: 'clients', label: 'Clients' }, { key: 'dash', label: 'Command' },
  { key: 'team', label: 'Crew list', also: ['Team', 'Crew list'] }, { key: 'booking', label: 'Booking intake' },
];
const crew = [{ key: 'home', label: 'Home' }, { key: 'avail', label: 'Availability' }, { key: 'deliv', label: 'Deliveries' }];

Deno.test('hashPath reads #/a/b, nothing else', () => {
  assertEquals(hashPath('#/salesdesk'), ['salesdesk']);
  assertEquals(hashPath('#/Command/Brain%20map'), ['command', 'brain-map']);
  assertEquals(hashPath('#/deliveries/late?x=1'), ['deliveries', 'late']);
  assertEquals(hashPath('#sec-x'), null);
  assertEquals(hashPath(''), null);
});

Deno.test('modules by key or label, with a section', () => {
  assertEquals(resolveHash(['salesdesk'], owner, true), { tab: 'salesdesk', section: undefined });
  assertEquals(resolveHash(['sales-desk'], owner, true), { tab: 'salesdesk', section: undefined });
  assertEquals(resolveHash(['deliveries', 'late'], owner, true), { tab: 'deliv', section: 'late' });
  assertEquals(resolveHash(['crew-list'], owner, true), { tab: 'team', section: undefined });
  assertEquals(resolveHash(['booking-intake'], owner, true), { tab: 'booking', section: undefined });
});

Deno.test('Command parts, Sales desk and Agents (0042) for Zuhayr only', () => {
  assertEquals(resolveHash(['command'], owner, true), { tab: 'home' });
  assertEquals(resolveHash(['command', 'brainmap'], owner, true), { tab: 'home', part: 'brainmap' });
  assertEquals(resolveHash(['command', 'schedule'], owner, true), { tab: 'home', part: 'schedule' });
  assertEquals(resolveHash(['command', 'agents'], owner, true), { tab: 'remote', section: 'agents' }); // F70
  assertEquals(resolveHash(['agents'], owner, true), { tab: 'remote', section: 'agents' });
  assertEquals(resolveHash(['command', 'salesdesk'], owner, true), { tab: 'salesdesk' });
  assertEquals(resolveHash(['decisions'], owner, true), { tab: 'home', part: 'decisions' });
  // A module wins over a Command part of the same name.
  assertEquals(resolveHash(['schedule'], owner, true), { tab: 'schedule', section: undefined });
  // Crew: Command links land on Home; tabs they don't have resolve to nothing (shell goes Home).
  assertEquals(resolveHash(['command', 'agents'], crew, false), { tab: 'home' });
  assertEquals(resolveHash(['salesdesk'], crew, false), null);
  assertEquals(resolveHash(['brainmap'], crew, false), null);
  assertEquals(resolveHash(['availability'], crew, false), { tab: 'avail', section: undefined });
});

Deno.test('setup waiting on Zuhayr vs real failures', () => {
  assertEquals(setupNeed('mega', 'GH_DISPATCH_TOKEN is not set, so the MEGA sorter was not started')?.what, 'MEGA sorter token');
  assertEquals(setupNeed('notion_leads', 'error: Leads not shared with the CrewHub Notion connection')?.what, 'Notion Leads');
  assertEquals(setupNeed('notion_webhook', 'page.updated: permission denied for function is_lead'), null);
  assertEquals(setupNeed('notion', null), null);
  assertEquals(setupNeeds([{ source: 'mega', error: 'GH_DISPATCH_TOKEN is not set' }, { source: 'mega2', last_error: 'GH_DISPATCH_TOKEN is not set' },
    { source: 'notion', error: 'timeout' }]).map((x) => x.what), ['MEGA sorter token']);
});
