// Global search (0027): a private client's real name is never matched for crew (they see
// private jobs by job type only); the owner finds it.
import { test, expect, title, ready } from './app';
import type { Page } from '@playwright/test';

// The seeded private (Thumbtack-style) client, scripts/seed-staging.mjs.
const PRIVATE = 'Rivera';

async function search(page: Page, q: string) {
  await page.getByRole('button', { name: 'Search', exact: true }).first().click(); // top bar
  const box = page.getByRole('combobox', { name: 'Search' });
  await box.fill(q);
  return page.getByRole('listbox', { name: 'Results' });
}

test("crew search can't find a private client's name; owner search can", async ({ as }) => {
  const crew = await as('crew1');
  await expect(title(crew)).toHaveText('Home');
  await ready(crew);
  const none = await search(crew, PRIVATE);
  await expect(none).toContainText(`Nothing found for "${PRIVATE}".`);
  await expect(none.getByRole('option')).toHaveCount(0);

  const owner = await as('owner');
  await expect(title(owner)).toHaveText('Home');
  await ready(owner);
  const found = await search(owner, PRIVATE);
  await expect(found.getByRole('option').filter({ hasText: PRIVATE }).first()).toBeVisible();
});
