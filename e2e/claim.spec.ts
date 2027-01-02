// Name claims (0012): signed in, but not linked to anyone on the crew list yet.
// Postgres enforces who can claim what (claim_name, owner-only decide_claim); this checks the
// app side: a new login sees names only and no team data, a pick asks first and sends exactly
// that id, a taken name shows the plain error, Cancel on a pending pick calls cancel_my_claim,
// and with no tries left there is nothing to pick. State lives in the fake (e2e/fake.ts).
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { fakeSupabase, UNCLAIMED, type FakeClaim } from './fake';

// Calls a login with no person must never make: team lists, shoots, money, private settings.
const PRIVATE = /\/rest\/v1\/(people|profiles|tickets|shoots|clients|hours|edits|settings|pay_rates|pay_periods|pay_lines|quotes|quote_bookings|price_book|rpc\/(home_dashboard|team_list|edit_board|my_week|my_pay_summary|stats_board))\b/;

async function open(browser: import('@playwright/test').Browser, use: object, claim: FakeClaim): Promise<{ ctx: BrowserContext; page: Page; rpcs: { fn: string; body: unknown }[]; leaks: string[] }> {
  const ctx = await browser.newContext({ ...use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'crew', { claim });
  const rpcs: { fn: string; body: unknown }[] = [], leaks: string[] = [];
  ctx.on('request', (r) => {
    const u = new URL(r.url());
    if (r.method() === 'OPTIONS') return;
    if (PRIVATE.test(u.pathname)) leaks.push(r.method() + ' ' + u.pathname);
    if (u.pathname.startsWith('/rest/v1/rpc/')) rpcs.push({ fn: u.pathname.split('/').pop()!, body: r.postDataJSON() });
  });
  const page = await ctx.newPage();
  await page.goto('/');
  return { ctx, page, rpcs, leaks };
}
const calls = (rpcs: { fn: string }[], fn: string) => rpcs.filter((r) => r.fn === fn);

test('new login: names only, asks first, sends the picked id, then waits for Zuhayr', async ({ browser }, info) => {
  const { ctx, page, rpcs, leaks } = await open(browser, info.project.use, { status: 'none', name: null, tries_left: 3 });
  await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible({ timeout: 20_000 });
  const names = page.locator('.names button');
  await expect(names).toHaveText(UNCLAIMED.map((p) => p.name));
  await expect(page.getByText('3 tries left.')).toBeVisible();

  // Cancel on the "Are you …?" sheet sends nothing.
  await names.filter({ hasText: 'Bea Cruz' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(calls(rpcs, 'claim_name'), 'claim sent after Cancel').toEqual([]);

  await names.filter({ hasText: 'Bea Cruz' }).click();
  await page.getByRole('dialog').getByRole('button', { name: "Yes, I'm Bea" }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for Zuhayr to approve' })).toBeVisible();
  await expect(page.getByText('You picked Bea Cruz.')).toBeVisible();
  expect(calls(rpcs, 'claim_name').map((r) => r.body)).toEqual([{ person: UNCLAIMED[0].id }]);
  expect(leaks, 'private data asked for by a login with no person').toEqual([]);
  await ctx.close();
});

test('new login: a name taken meanwhile shows the plain error and stays on the list', async ({ browser }, info) => {
  const { ctx, page, rpcs } = await open(browser, info.project.use, { status: 'none', name: null, tries_left: 3 });
  await page.locator('.names button', { hasText: 'Omar Haddad' }).click({ timeout: 20_000 });
  await page.getByRole('dialog').getByRole('button', { name: "Yes, I'm Omar" }).click();
  await expect(page.locator('.msg.err')).toHaveText('That name is already taken. Pick another or ask Zuhayr.');
  await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
  expect(calls(rpcs, 'claim_name')).toHaveLength(1);
  await ctx.close();
});

test('pending pick: Wrong name? Cancel calls cancel_my_claim and shows the list again', async ({ browser }, info) => {
  const { ctx, page, rpcs, leaks } = await open(browser, info.project.use, { status: 'pending', name: 'Bea Cruz', tries_left: 2 });
  await expect(page.getByRole('heading', { name: 'Waiting for Zuhayr to approve' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.names')).toHaveCount(0);
  await page.getByRole('button', { name: 'Wrong name? Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
  expect(calls(rpcs, 'cancel_my_claim')).toHaveLength(1);
  expect(calls(rpcs, 'claim_name')).toEqual([]);
  expect(leaks).toEqual([]);
  await ctx.close();
});

test('no tries left: nothing to pick, the name list is never asked for', async ({ browser }, info) => {
  const { ctx, page, rpcs, leaks } = await open(browser, info.project.use, { status: 'rejected', name: 'Bea Cruz', tries_left: 0 });
  await expect(page.getByRole('heading', { name: 'Ask Zuhayr to add you' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.names button')).toHaveCount(0);
  expect(calls(rpcs, 'unclaimed_names')).toEqual([]);
  expect(calls(rpcs, 'claim_name')).toEqual([]);
  expect(leaks).toEqual([]);
  await ctx.close();
});
