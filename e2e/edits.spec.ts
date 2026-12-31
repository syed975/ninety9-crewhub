// Edit board review rule (0028, F8): an editor moves their own edit up to In review; only
// Zuhayr (or Huzaifa, for crew edits) can Approve and deliver or Request changes. Crew can't
// mark their own edit Delivered. The fake (e2e/fake.ts) serves the same edit_board rows to every
// role, so this checks the app's own buttons. edit_review() checks the same rule on the server.
import { test, expect, type Page } from '@playwright/test';
import { fakeSupabase, type Role } from './fake';

const IN_REVIEW = '#sec-edit-00000000-0000-0000-0000-0000000000e1'; // Adam's, In review
const NOT_STARTED = '#sec-edit-00000000-0000-0000-0000-0000000000e2'; // Adam's, Not started

/** Open Edits by link and wait for it to load. On a phone only one step shows: pick it. */
async function openEdits(page: Page, phone: boolean, step: string): Promise<void> {
  await page.goto('/?tab=edits');
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Edits');
  await expect(page.locator('.pane > .skel, .pane > .snap, .topbar.loading')).toHaveCount(0, { timeout: 20_000 });
  if (phone) await page.locator('.eb-steps [role=tab]', { hasText: step }).click();
}

for (const role of ['owner', 'partner'] as Role[]) {
  test(`${role} Edits: Approve and Request changes on a crew edit in review`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role);
    const page = await ctx.newPage();
    await openEdits(page, info.project.name === 'phone', 'In review');
    const card = page.locator(IN_REVIEW);
    await expect(card).toBeVisible();
    await expect(card).toContainText('Adam'); // leads see whose edit it is
    await expect(card.locator('summary', { hasText: 'Approve' })).toBeVisible();
    await expect(card.locator('summary', { hasText: 'Request changes' })).toBeVisible();
    await expect(card.getByRole('link', { name: 'Open review link' })).toBeVisible();
    await ctx.close();
  });
}

test('crew Edits: own edit in review has no Approve or Request changes', async ({ browser }, info) => {
  const phone = info.project.name === 'phone';
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'crew');
  const asked: string[] = [];
  ctx.on('request', (r) => { if (/\/rpc\/edit_review\b/.test(r.url())) asked.push(r.url()); });
  const page = await ctx.newPage();
  await openEdits(page, phone, 'In review');
  const card = page.locator(IN_REVIEW);
  await expect(card).toBeVisible();
  await expect(card.locator('summary', { hasText: 'Approve' })).toHaveCount(0);
  await expect(card.locator('summary', { hasText: 'Request changes' })).toHaveCount(0);
  await expect(card.locator('summary', { hasText: 'Send for review' })).toHaveCount(0); // already sent
  // The other half: Adam's not-started edit has his own buttons (Start, Send for review).
  if (phone) await page.locator('.eb-steps [role=tab]', { hasText: 'To do' }).click(); // editStatus() word
  const todo = page.locator(NOT_STARTED);
  await expect(todo.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
  await expect(todo.locator('summary', { hasText: 'Send for review' })).toBeVisible();
  await expect(todo.locator('summary', { hasText: 'Approve' })).toHaveCount(0);
  expect(asked, 'crew called edit_review').toEqual([]);
  await ctx.close();
});
