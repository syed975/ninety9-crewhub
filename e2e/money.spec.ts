// Money rule in the app (CLAUDE.md): pay rates, payroll, client prices and quotes are owner-only.
// Huzaifa only with settings.partner_money on (off in the fake), crew never.
// Each role opens Home and every tab it has. Partner and crew must never ASK for an owner-money
// table or RPC: the fake (e2e/fake.ts) serves every table to every role and has no RLS, so this
// checks the app's own role checks. RLS on the real tables is checked in supabase/tests/rls.sql.
// Crew's own pay (my_pay_summary, my_pay_statements) is theirs to see and is not in the list.
// stats_board is asked by the partner on purpose: the server drops its money keys unless
// partner_money is on (0078, k_money). Crew must not ask for it at all (it returns null for them).
import { test, expect, type Page } from '@playwright/test';
import { fakeSupabase, type Role } from './fake';

const MONEY_TABLES = ['pay_rates', 'pay_periods', 'pay_lines', 'quotes', 'quote_bookings', 'price_book'];
const MONEY_RPCS = ['stats_goal_set', 'pay_period_preview', 'payroll_ready_count',
  'close_pay_period', 'reopen_pay_period', 'mark_pay_paid'];
const pattern = (rpcs: string[]) => new RegExp(`/rest/v1/(${MONEY_TABLES.join('|')}|rpc/(${rpcs.join('|')}))(\\?|$)`);
const MONEY: Record<Role, RegExp> = {
  owner: pattern([...MONEY_RPCS, 'stats_board']),
  partner: pattern(MONEY_RPCS),
  crew: pattern([...MONEY_RPCS, 'stats_board']),
};

/** Open Home, then every tab in the bar (phone) or sidebar (laptop), waiting for each to load. */
async function visitAll(page: Page, phone: boolean): Promise<string[]> {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Home');
  const items = page.locator(phone ? 'nav.tabbar .nav-item' : 'nav.side .nav-item');
  const names: string[] = [];
  for (let i = 0; i < await items.count(); i++) {
    const item = items.nth(i);
    const name = (await item.locator('.lbl').innerText()).trim();
    await item.click();
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(name);
    await expect(page.locator('.pane > .skel, .pane > .snap, .topbar.loading')).toHaveCount(0, { timeout: 20_000 });
    names.push(name);
  }
  return names;
}

for (const role of ['partner', 'crew'] as Role[]) {
  test(`${role}: no screen asks for pay rates, payroll, quotes or prices`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
    await fakeSupabase(ctx, role);
    const asked: string[] = [];
    ctx.on('request', (r) => { if (MONEY[role].test(r.url())) asked.push(new URL(r.url()).pathname); });
    const page = await ctx.newPage();
    const names = await visitAll(page, info.project.name === 'phone');
    expect(names.length, 'tabs').toBeGreaterThan(1);
    expect(asked, `${role} asked for owner-money data`).toEqual([]);
    await ctx.close();
  });
}

// The other half: the list above really matches what Zuhayr's screens ask for, so the partner
// and crew tests can't pass just because the pattern is wrong.
test('owner: the money pattern matches what the owner screens ask for', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the laptop sidebar lists every owner tab');
  const ctx = await browser.newContext({ ...info.project.use, serviceWorkers: 'block' });
  await fakeSupabase(ctx, 'owner');
  const asked: string[] = [];
  ctx.on('request', (r) => { if (MONEY.owner.test(r.url())) asked.push(new URL(r.url()).pathname); });
  const page = await ctx.newPage();
  await visitAll(page, false);
  // Stats (stats_board) and Pay (pay_periods, payroll_ready_count) at least.
  expect(asked.some((p) => p.endsWith('/stats_board')), 'owner asked for stats_board').toBe(true);
  expect(asked.some((p) => !p.includes('/rpc/')), 'owner asked for a money table').toBe(true);
  await ctx.close();
});
