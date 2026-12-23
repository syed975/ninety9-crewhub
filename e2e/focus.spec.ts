// F72 (0086): Zuhayr's Home asks only his focus list (Sales/Zuhayr focus list.md, max 5), then
// "Decided by agents", info only. Against the fake Supabase (e2e/fake.ts): runs with the smoke test.
import { test, expect } from '@playwright/test';
import { fakeSupabase } from './fake';

test('owner Home: Needs you is the focus list only, Decided by agents has no buttons', async ({ browser }, info) => {
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'owner');
  const page = await ctx.newPage();
  await page.goto('/');
  const needs = page.locator('#sec-needsyou');
  await expect(needs.locator('.fo-row')).toHaveCount(4);
  await expect(needs.locator('.fo-row').first()).toContainText('Justin Pickering');
  await expect(needs).toContainText('Updated');
  // No other asks: the only buttons in Needs you are the four Done ticks.
  await expect(needs.getByRole('button')).toHaveCount(4);
  await expect(needs.locator('.nrow')).toHaveCount(0);
  await expect(page.locator('#sec-onboarding-asks, #sec-addschedule')).toHaveCount(0);
  // The header bell counts the focus list.
  await expect(page.locator('.topbar .bell')).toHaveAttribute('aria-label', 'Needs you, 4');
  // Decided by agents: rows expand on tap, nothing else to press.
  const feed = page.locator('#sec-decided');
  await expect(feed.locator('.fo-item')).toHaveCount(3);
  await expect(feed.getByRole('button')).toHaveCount(3);
  const first = feed.locator('.fo-item').first();
  await first.click();
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  // Done hides the row on this phone, the count follows.
  await needs.getByRole('button', { name: /^Done: Sign-ins/ }).click();
  await expect(needs.locator('.fo-row:visible')).toHaveCount(3);
  await expect(page.locator('.topbar .bell')).toHaveAttribute('aria-label', 'Needs you, 3');
  await ctx.close();
});

test('partner and crew Home: no focus list', async ({ browser }, info) => {
  for (const role of ['partner', 'crew'] as const) {
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role);
    const page = await ctx.newPage();
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Home');
    await expect(page.locator('.fo-row')).toHaveCount(0);
    await ctx.close();
  }
});
