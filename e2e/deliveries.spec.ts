// Owner-only lists on Deliveries (0088 delivery messages, 0089 monthly client reports).
// Zuhayr sees both. Huzaifa and crew never see them, and their app never even asks for those
// tables: the fake (e2e/fake.ts) serves rows to every role, so only the app's own check stops it.
// RLS on the real tables is checked separately in supabase/tests/rls.sql (sections 88 and 89).
import { test, expect, type Page } from '@playwright/test';
import { fakeSupabase, type Role } from './fake';

const MONEY = /\/rest\/v1\/(delivery_messages|client_reports)\b/;

/** Open Deliveries from the sidebar and wait for it to finish loading. */
async function openDeliveries(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Home');
  await page.locator('nav.side .nav-item', { hasText: 'Deliveries' }).click();
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Deliveries');
  await expect(page.locator('.pane > .skel, .pane > .snap, .topbar.loading')).toHaveCount(0, { timeout: 20_000 });
}

test('owner Deliveries: delivery messages and monthly client reports, with Copy / Sent / Skip', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'Deliveries is opened from the laptop sidebar');
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'owner');
  const page = await ctx.newPage();
  await openDeliveries(page);
  const msgs = page.locator('#sec-dvmsg');
  await expect(msgs).toBeVisible();
  await expect(msgs.locator('.dv-n')).toHaveText('1');
  await expect(msgs).toContainText('Fundraiser dinner');
  await expect(msgs).toContainText('No gallery link yet');
  for (const b of ['Copy', 'Sent', 'Skip']) await expect(msgs.getByRole('button', { name: b, exact: true })).toBeVisible();
  const reports = page.locator('#sec-dvreport');
  await expect(reports).toBeVisible();
  await expect(reports.locator('.dv-n')).toHaveText('1');
  await expect(reports).toContainText('ICF');
  await expect(reports).toContainText('1 shoot, 1 delivered');
  // Skip hides the card at once (saved after the Undo window) and the section goes with it.
  await msgs.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(msgs).toBeHidden();
  await ctx.close();
});

for (const role of ['partner', 'crew'] as Role[]) {
  test(`${role} Deliveries: no delivery messages or client reports, never asked for`, async ({ browser }, info) => {
    test.skip(info.project.name === 'phone', 'Deliveries is opened from the laptop sidebar');
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role);
    const asked: string[] = [];
    ctx.on('request', (r) => { if (MONEY.test(r.url())) asked.push(r.url()); });
    const page = await ctx.newPage();
    await openDeliveries(page);
    await expect(page.locator('#sec-dvmsg, #sec-dvreport')).toHaveCount(0);
    await expect(page.locator('.pane')).not.toContainText('Delivery messages');
    await expect(page.locator('.pane')).not.toContainText('Monthly client reports');
    expect(asked, `${role} asked for owner-only tables`).toEqual([]);
    await ctx.close();
  });
}
