// Smoke (F69): every role's Home and every tab opens against a fake Supabase (e2e/fake.ts),
// with no console errors, no page errors, no blank screen and no "Couldn't load". No keys.
//   npm run e2e:smoke                    (builds against the fake, then runs phone + desktop)
// The full staging suite is the rest of e2e/ (branch e2e-pipeline).
import { test, expect, type Page } from '@playwright/test';
import { fakeSupabase, type Role } from './fake';

// Allowed console noise: the CSP inline-style warning some browsers print.
const IGNORE = /Content Security Policy.*style|style-src/i;

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  return errors;
}

/** The open screen finished loading: no skeleton, no saved snapshot, something on it, no error state. */
async function settled(page: Page, label: string): Promise<void> {
  const pane = page.locator('.pane');
  const loading = page.locator('.pane > .skel, .pane > .snap, .topbar.loading');
  await expect(pane, `${label}: loads`).toBeVisible();
  // Right after a tab click the title can switch before the screen puts in its skeleton, so a
  // one-shot read saw an empty pane on slower machines (CI, 12/28). Wait until the screen is
  // done loading AND has text; a screen that stays blank still fails after 20 s.
  await expect.poll(async () => (await loading.count()) === 0 && (await pane.innerText()).trim().length > 0,
    { message: `${label}: done loading, not blank`, timeout: 20_000 }).toBe(true);
  // Soft: one run lists every screen that failed, not just the first.
  await expect.soft(page.locator('.pane .load-error'), `${label}: no Couldn't load`).toHaveCount(0);
}

for (const role of ['owner', 'partner', 'crew'] as Role[]) {
  test(`${role}: Home and every tab open`, async ({ browser }, info) => {
    const phone = info.project.name === 'phone';
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role);
    const page = await ctx.newPage();
    const errors = await open(page);
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Home');
    await settled(page, `${role} Home`);
    // Phone: the bottom bar. Laptop: the sidebar, which lists every tab this role has.
    const items = page.locator(phone ? 'nav.tabbar .nav-item' : 'nav.side .nav-item');
    const n = await items.count();
    expect(n, 'tabs').toBeGreaterThan(phone ? 1 : 4);
    for (let i = 0; i < n; i++) {
      const item = items.nth(i);
      const name = (await item.locator('.lbl').innerText()).trim();
      await item.click();
      await expect(page.getByRole('heading', { level: 1 }).first(), `${role} ${name}: title`).toHaveText(name);
      await settled(page, `${role} ${name}`);
    }
    expect(errors, `${role}: console errors`).toEqual([]);
    await ctx.close();
  });
}

test('a release installs itself once, then falls back to "Update ready, tap to reload"', async ({ browser }, info) => {
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'crew');
  await ctx.route('**/version.json', (r) => r.fulfill({ contentType: 'application/json', body: '{"build":"newer"}' }));
  const page = await ctx.newPage();
  const errors = await open(page);
  await settled(page, 'crew Home');
  // A newer release reloads the app by itself once (src/lib/update.ts, 12/20)...
  // The reload can land mid-read ("execution context destroyed"): treat that as not yet and read again.
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('slate-auto-reload')).catch(() => null), { timeout: 15_000 }).toBe('newer');
  // ...and if the server still says newer after that (never loops), the bar is the fallback.
  const bar = page.getByRole('button', { name: 'Update ready, tap to reload' });
  await expect(bar).toBeVisible();
  await bar.click();
  await page.waitForLoadState('load');
  await settled(page, 'crew Home after reload');
  expect(errors).toEqual([]);
  await ctx.close();
});

test('a screen that fails shows "Couldn\'t load." with Retry, not a blank page', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the sidebar lists Creative');
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'owner');
  // Creative's code file can't be fetched (what an old build sees after a release).
  await ctx.route(/\/assets\/creative-[^/]+\.js$/, (r) => r.abort());
  const page = await ctx.newPage();
  await open(page);
  await settled(page, 'owner Home');
  await page.locator('nav.side .nav-item', { hasText: 'Creative' }).click();
  await expect(page.locator('.pane .load-error')).toContainText("Couldn't load.");
  await expect(page.locator('.pane .load-error').getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Update ready, tap to reload' })).toBeVisible();
  await ctx.close();
});
