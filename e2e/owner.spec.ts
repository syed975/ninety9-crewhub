// Owner: lands on Command; every "Needs you" row opens where that work gets done; every tab loads.
import { test, expect, title, goTab, checkLayout, eachTab, noOverflow, ready } from './app';
import type { Page } from '@playwright/test';

// F68: Command is out of the sidebar (Home and Remote cover it). Its route still works.
async function openCommand(page: Page): Promise<void> {
  await page.goto('/?tab=dash');
  await expect(title(page)).toHaveText('Command');
  await ready(page);
}

// "Needs you" row text → the tab (and section) it should open. Same order as dashboard.ts.
const TARGETS: [RegExp, string, string | null][] = [
  [/name claims? to approve/, 'Crew hub', 'approvals'],
  [/crew requests? open/, 'Crew hub', 'requests'],
  [/hours entr(y|ies) to approve/, 'Pay', null],
  [/pay periods? ready to close/, 'Payroll', 'periods'],
  [/shoots? in the next 3 days with no crew/, 'Schedule', null], // ?tab=shoots is Schedule since 0032
  [/edits? past due/, 'Creative', 'queue'],
  [/past or undated jobs? still open/, 'Command', 'past'],
  [/decisions? waiting \(Today\)/, 'Office', 'decisions'], // when the brain snapshot has decisions
];

test('owner lands on Home; each Command "Needs you" row opens the right place', async ({ as, phone }) => {
  const page = await as('owner');
  await expect(title(page)).toHaveText('Home');
  await ready(page);
  await checkLayout(page, phone, ['Home', 'Schedule', 'Pipeline', 'Team']);
  await noOverflow(page, phone, 'Home');
  await openCommand(page);

  const rows = await page.locator('#sec-needs .need .need-t').allTextContents();
  // The seed guarantees at least: requests, hours, a shoot with no crew, a late edit, a past job.
  expect(rows.length).toBeGreaterThanOrEqual(5);
  for (const text of rows) {
    const target = TARGETS.find(([re]) => re.test(text));
    expect(target, `no expected target for "${text}"`).toBeTruthy();
    const [, tab, section] = target!;
    await openCommand(page);
    await page.locator('#sec-needs .need', { hasText: text }).click();
    await expect(title(page)).toHaveText(tab);
    await ready(page);
    if (section) await expect(page.locator(`#sec-${section}`)).toBeVisible();
    await noOverflow(page, phone, `${tab} from "${text}"`);
  }
});

test('owner: every tab loads', async ({ as, phone }) => {
  const page = await as('owner');
  await expect(title(page)).toHaveText('Home');
  const labels = await eachTab(page, phone, (label, text) => {
    expect(text.length, `${label} is empty`).toBeGreaterThan(0);
  });
  for (const l of ['Home', 'Posts', 'Crew hub', 'Office', 'Remote', 'Booking intake', 'Pay', 'Payroll', 'Quotes', 'People', 'Settings', 'Inbox']) expect(labels).toContain(l);
  expect(labels, 'Command is reached from Remote, not the sidebar (F68)').not.toContain('Command');
});

test('owner: Booking intake shows the private budget and contact (owner only)', async ({ as, phone }) => {
  const page = await as('owner');
  await expect(title(page)).toHaveText('Home');
  await goTab(page, 'Booking intake', phone);
  const card = page.locator('.bintake', { hasText: 'Pat Lee' });
  await expect(card).toContainText('Budget: $2,000–$3,000');
  await expect(card).toContainText('pat.lee@example.test');
});
