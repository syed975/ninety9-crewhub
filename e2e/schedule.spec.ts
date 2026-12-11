// Schedule views (0029): owner Master / Lanes show real titles (also a private client's);
// crew get nothing from schedule_lanes and no lead views; Load has no money.
import { test, expect, title, goTab, ready, pageText } from './app';
import type { Page } from '@playwright/test';

// Seeded private (Thumbtack-style) shoot, 8 days out (scripts/seed-staging.mjs).
const REAL = 'Rivera family – Family portraits (Thumbtack)';
const real = REAL.toLowerCase(); // pageText() is lower case

async function view(page: Page, name: string) {
  await page.getByRole('tablist', { name: 'View' }).getByRole('tab', { name, exact: true }).click();
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
  await ready(page);
}

test('owner: Master and Lanes show real titles; Load has no money', async ({ as, phone }) => {
  const page = await as('owner');
  await expect(title(page)).toHaveText('Home');
  await goTab(page, 'Schedule', phone);

  await view(page, 'Lanes');
  await expect(page.getByRole('button', { name: new RegExp(REAL.replace(/[()]/g, '\\$&')) }).first()).toBeAttached();

  await view(page, 'Master');
  if (!(await pageText(page)).includes(real)) await page.getByRole('button', { name: 'Next month' }).click();
  await ready(page);
  expect(await pageText(page)).toContain(real);

  await view(page, 'Load');
  const text = await pageText(page);
  expect(text).toContain('crew load');
  expect(text.match(/\$|\brate\b|\bpay\b|price/i)?.[0], 'money on Load').toBeUndefined();
});

test('crew: no access to schedule_lanes and no lead views', async ({ as, phone }) => {
  const page = await as('crew1');
  await expect(title(page)).toHaveText('Home');
  await goTab(page, 'Schedule', phone);
  const tabs = await page.getByRole('tablist', { name: 'View' }).getByRole('tab').allTextContents();
  for (const v of ['Master', 'Lanes', 'Load']) expect(tabs).not.toContain(v);

  const res = await page.evaluate(async () => {
    type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown[] | null; error: { message: string } | null }> };
    const sb = (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase;
    const t = new Date().toISOString().slice(0, 10);
    const { data, error } = await sb.rpc('schedule_lanes', { from_day: t, to_day: t.slice(0, 8) + '28' });
    return { rows: data?.length ?? 0, error: error?.message ?? null };
  });
  expect(res.rows).toBe(0);
  expect(await pageText(page)).not.toContain(real);
});
