// Hours (0005, 0022): log hours by hand, remove an entry still waiting for approval.
// RLS on hours checks person_id and that only pending rows can be deleted; this checks the app
// never sends anyone else's id, sends nothing for a bad value, and offers Remove only on
// pending rows. The fake's my_week (e2e/fake.ts) has one pending (f1) and one approved (f2)
// entry today.
import { test, expect, type Page } from '@playwright/test';
import { fakeSupabase, PEOPLE, type Role } from './fake';

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const H1 = '00000000-0000-0000-0000-0000000000f1';

async function openHours(page: Page): Promise<void> {
  await page.goto('/?tab=hours');
  await expect(page.locator('#sec-week')).toBeVisible({ timeout: 20_000 });
}

for (const role of ['crew', 'owner'] as Role[]) {
  test(`${role} Hours: bad value sends nothing, 2.5h sends one own row for today`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role);
    const sent: unknown[] = [];
    ctx.on('request', (r) => { if (/\/rest\/v1\/hours\b/.test(r.url()) && r.method() === 'POST') sent.push(r.postDataJSON()); });
    const page = await ctx.newPage();
    await openHours(page);

    const form = page.locator('#sec-log');
    await form.locator('summary').click();
    const n = form.getByLabel('Hours');
    const add = form.getByRole('button', { name: 'Log hours' });
    await n.fill('0');
    await add.click();
    await expect(form.locator('.field-err:not([hidden])')).toHaveText('Enter hours between 0.25 and 24.');
    await n.fill('25');
    await add.click();
    await expect(form.locator('.field-err:not([hidden])')).toHaveText('Enter hours between 0.25 and 24.');
    expect(sent, 'sent with a bad value').toEqual([]);

    await n.fill('2.5');
    await form.getByLabel('What you did').fill('Color pass');
    await add.click();
    await expect.poll(() => sent.length).toBe(1);
    const row = (Array.isArray(sent[0]) ? sent[0][0] : sent[0]) as Record<string, unknown>;
    expect(row.person_id).toBe(PEOPLE[role].id);
    expect(row.date).toBe(today());
    expect(row.hours).toBe(2.5);
    expect(row.note).toBe('Color pass');
    await ctx.close();
  });
}

test('crew Hours: Remove only on pending hours, asks first, deletes that one row', async ({ browser }, info) => {
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'crew');
  const deleted: string[] = [];
  ctx.on('request', (r) => { if (/\/rest\/v1\/hours\b/.test(r.url()) && r.method() === 'DELETE') deleted.push(r.url()); });
  const page = await ctx.newPage();
  await openHours(page);

  const week = page.locator('#sec-week');
  await expect(week.locator('.sheet-entry')).toHaveCount(2);
  const pending = week.locator('.sheet-entry', { hasText: 'Pending' });
  const approved = week.locator('.sheet-entry', { hasText: 'Approved' });
  await expect(approved.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await expect(pending.getByRole('button', { name: /^Remove 3h/ })).toBeVisible();

  // Cancel first: nothing deleted. Then confirm: exactly the pending row's id.
  await pending.getByRole('button', { name: /^Remove 3h/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(deleted, 'deleted after Cancel').toEqual([]);
  await pending.getByRole('button', { name: /^Remove 3h/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(() => deleted.length).toBe(1);
  expect(new URL(deleted[0]).searchParams.get('id')).toBe(`eq.${H1}`);
  await ctx.close();
});
