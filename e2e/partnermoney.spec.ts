// settings.partner_money (CLAUDE.md money rule): Huzaifa gets Pay, Payroll and Quotes only while
// Zuhayr has it on; crew never, whatever the setting. The fake (e2e/fake.ts) has no RLS, so this
// checks the app's own tab rules (modules/index.ts `visible`). RLS on pay and price tables is
// checked in supabase/tests/rls.sql.
import { test, expect, type Page } from '@playwright/test';
import { fakeSupabase, type Role } from './fake';

const MONEY_TABS = ['Pay', 'Payroll', 'Quotes'];

/** Names in the laptop sidebar (every tab this person has). */
async function sidebar(page: Page): Promise<string[]> {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Home');
  const items = page.locator('nav.side .nav-item .lbl');
  await expect(items.first()).toBeVisible();
  return (await items.allInnerTexts()).map((t) => t.trim());
}

/** Open a tab by link (?tab=key) and return the screen title it lands on. */
async function openByLink(page: Page, key: string): Promise<string> {
  await page.goto(`/?tab=${key}`);
  const h1 = page.getByRole('heading', { level: 1 }).first();
  await expect(h1).not.toHaveText('');
  await expect(page.locator('.pane > .skel, .pane > .snap, .topbar.loading')).toHaveCount(0, { timeout: 20_000 });
  return (await h1.innerText()).trim();
}

const cases: { role: Role; on: boolean; sees: boolean }[] = [
  { role: 'partner', on: false, sees: false },
  { role: 'partner', on: true, sees: true },
  { role: 'crew', on: true, sees: false }, // the setting is for Huzaifa only
];

for (const { role, on, sees } of cases) {
  test(`${role}, partner_money ${on ? 'on' : 'off'}: Pay, Payroll and Quotes ${sees ? 'shown' : 'hidden'}`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role, { partnerMoney: on });
    const page = await ctx.newPage();
    if (info.project.name === 'desktop') {
      const names = await sidebar(page);
      for (const t of MONEY_TABS) expect(names.includes(t), `${t} in the sidebar`).toBe(sees);
    }
    // A link (push, notification) to a tab this person doesn't have lands somewhere else.
    for (const [key, title] of [['pay', 'Pay'], ['payroll', 'Payroll'], ['quote', 'Quotes']]) {
      const landed = await openByLink(page, key);
      if (sees) expect(landed, `?tab=${key}`).toBe(title);
      else expect(landed, `?tab=${key}`).not.toBe(title);
    }
    await ctx.close();
  });
}
