// Availability (F27, 0044): tap a block to set it, nothing is sent until Save, and Save writes
// only the days that changed, as the signed-in person's own rows. RLS (availability policies)
// checks person_id on the server; this checks the app never sends anyone else's id.
// The fake answers availability with no rows, so every day starts "Not set".
import { test, expect, type Page } from '@playwright/test';
import { fakeSupabase, PEOPLE, type Role } from './fake';

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });

async function openAvail(page: Page): Promise<void> {
  await page.goto('/?tab=avail');
  await expect(page.locator('.av2 h2')).toHaveText('Availability', { timeout: 20_000 });
}

for (const role of ['crew', 'owner'] as Role[]) {
  test(`${role} Availability: tap Morning, Save sends one own row`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role);
    // Every write to availability, with its body (upsert = POST).
    const sent: unknown[] = [];
    ctx.on('request', (r) => { if (/\/rest\/v1\/availability\b/.test(r.url()) && r.method() === 'POST') sent.push(r.postDataJSON()); });
    const page = await ctx.newPage();
    await openAvail(page);

    const save = page.locator('.av2-save button');
    await expect(save).toBeDisabled();
    const day = page.locator('.av2-day.today');
    await expect(day.locator('.av2-sum')).toHaveText('Not set');

    // One tap = free, the second = busy. Still nothing sent.
    const morning = day.locator('.av2-b', { hasText: 'Morning' });
    await morning.click();
    await expect(morning).toHaveClass(/\bfree\b/);
    await expect(day.locator('.av2-sum')).toHaveText(/^Free /);
    await expect(save).toHaveText('Save 1 day');
    await expect(page.locator('.av2-status')).toContainText('Not saved yet');
    await morning.click();
    await expect(morning).toHaveClass(/\bbusy\b/);
    await expect(day.locator('.av2-sum')).toHaveText('Busy');
    await morning.click(); // back to not set: no change left to save
    await expect(save).toBeDisabled();
    await morning.click(); // free again
    expect(sent, 'sent before Save').toEqual([]);

    await save.click();
    await expect.poll(() => sent.length).toBe(1);
    const rows = (Array.isArray(sent[0]) ? sent[0] : [sent[0]]) as { person_id: string; day: string; mode: string; slots: Record<string, string> }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].person_id).toBe(PEOPLE[role].id);
    expect(rows[0].day).toBe(today());
    expect(rows[0].mode).toBe('shoot');
    expect(rows[0].slots).toEqual({ 8: 'free', 9: 'free', 10: 'free', 11: 'free' });
    await ctx.close();
  });
}

test('crew Availability: Edits only marks every day edit, Clear asks first', async ({ browser }, info) => {
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'crew');
  const sent: unknown[] = [];
  ctx.on('request', (r) => { if (/\/rest\/v1\/availability\b/.test(r.url()) && r.method() === 'POST') sent.push(r.postDataJSON()); });
  const page = await ctx.newPage();
  await openAvail(page);

  await page.getByRole('radio', { name: 'Edits only' }).click();
  await expect(page.getByRole('radio', { name: 'Edits only' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.av2-save button')).toHaveText('Save 14 days');

  // Clear asks before it empties the screen; Cancel leaves it as is.
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page.getByText('Clear all 14 days?')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Clear all 14 days?')).toHaveCount(0);

  await page.locator('.av2-save button').click();
  await expect.poll(() => sent.length).toBe(1);
  const rows = sent[0] as { person_id: string; mode: string }[];
  expect(rows).toHaveLength(14);
  expect(new Set(rows.map((r) => r.person_id))).toEqual(new Set([PEOPLE.crew.id]));
  expect(new Set(rows.map((r) => r.mode))).toEqual(new Set(['edit']));
  await ctx.close();
});
