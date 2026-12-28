// Appearance (Slate, 0033): a look picked on Me applies at once, is saved to the profile and is
// still there after a reload and on another device. Uses E2E Crew Two and puts it back.
import { test, expect, title, goTab, ready } from './app';
import { account, lit, sql } from './staging';

test('Appearance switches the look and it survives a reload', async ({ as, phone }) => {
  const me = account('crew2').personId!;
  const reset = `update public.profiles set ui_style = null, ui_palette = null where person_id = ${lit(me)}`;
  await sql(reset);
  try {
    const page = await as('crew2');
    await expect(title(page)).toHaveText('Home');
    await goTab(page, 'Me', phone);
    const look = page.locator('#sec-look');
    await look.getByRole('button', { name: 'Synthwave' }).click(); // Grid · Synthwave
    await expect(look.getByRole('button', { name: 'Synthwave' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-style', 'grid');
    await expect(page.locator('html')).toHaveAttribute('data-palette', 'synthwave');
    await expect.poll(async () => (await sql<{ s: string; p: string }>(
      `select ui_style as s, ui_palette as p from public.profiles where person_id = ${lit(me)}`))[0])
      .toEqual({ s: 'grid', p: 'synthwave' });

    await page.reload();
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('data-style', 'grid');
    await expect(page.locator('html')).toHaveAttribute('data-palette', 'synthwave');

    const other = await as('crew2'); // a new browser: comes from the profile
    await ready(other);
    await expect(other.locator('html')).toHaveAttribute('data-style', 'grid');
  } finally {
    await sql(reset);
  }
});
