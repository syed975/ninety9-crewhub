// Command on Zuhayr's Home (0034, F15/F16): owner-only data, the master calendar's person chips,
// and the Focus layout. F72: no Decisions or Tasks on Home (Home asks only the focus list); a brain
// decision shows on Remote → Sales → Decisions instead.
import { test, expect, title, ready, goTab } from './app';
import type { Page } from '@playwright/test';
import { lit, sql, tag } from './staging';

const SECTIONS = ['overview', 'schedule', 'crew', 'sales', 'money', 'brainmap', 'you'];

/** Count command_center() calls this page makes from now on. */
function countCalls(page: Page): () => number {
  let n = 0;
  page.on('request', (r) => { if (r.url().includes('/rest/v1/rpc/command_center')) n++; });
  return () => n;
}
const rpc = (page: Page, fn: string) => page.evaluate(async (f) => {
  type Sb = { rpc: (f: string) => Promise<{ data: unknown; error: { message: string } | null }> };
  const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc(f);
  return { data, error: error?.message ?? null };
}, fn);

/** F49: Command on Home loads only once it scrolls into view. Bring it in and wait for it. */
async function showCommand(page: Page): Promise<void> {
  await ready(page);
  await page.locator('.command-cc').scrollIntoViewIfNeeded();
  await expect(page.locator('#cc-overview')).toBeVisible();
  await ready(page);
}

async function ownerHome(as: (w: 'owner') => Promise<Page>): Promise<Page> {
  const page = await as('owner');
  await expect(title(page)).toHaveText('Home');
  await showCommand(page);
  return page;
}

test('owner sees the Command sections; crew and partner never call command_center', async ({ as }) => {
  const owner = await ownerHome(as);
  for (const id of SECTIONS) await expect(owner.locator(`#cc-${id}`), `section ${id}`).toBeVisible();
  for (const id of ['decisions', 'tasks']) await expect(owner.locator(`#cc-${id}`), `F72: no ${id} on Home`).toHaveCount(0);
  await expect(owner.locator('#cc-sales')).toContainText('Fixture'); // 0034 fixture leads on staging

  for (const who of ['crew1', 'partner'] as const) {
    const page = await as(who);
    const calls = countCalls(page);
    await page.reload();
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    await page.waitForTimeout(2_000); // the lazy Command chunk would have asked by now
    expect(calls(), `${who} command_center calls`).toBe(0);
    await expect(page.locator('#cc-overview')).toHaveCount(0);
  }

  // Partner with partner_money on still gets nothing (Zuhayr's view only).
  try {
    await sql(`update public.settings set partner_money = true where id = 1`);
    const partner = await as('partner');
    await expect(title(partner)).toHaveText('Home');
    const r = await rpc(partner, 'command_center');
    expect(r.data, 'command_center for partner with partner_money').toBeNull();
  } finally {
    await sql(`update public.settings set partner_money = false where id = 1`);
  }
});

test('F72: a brain decision is not on Home; it waits on Remote → Sales → Decisions', async ({ as, phone }) => {
  const key = `e2e-dec-${tag()}`, text = `E2E decision ${key}`;
  const dec = `jsonb_build_object('key', ${lit(key)}, 'rank', 0, 'text', ${lit(text)}, 'dollars', 0,
                 'options', jsonb_build_array(jsonb_build_object('label', 'Yes'), jsonb_build_object('label', 'No')))`;
  // Add it to the brain snapshot (create the row if staging has none yet); removed afterwards.
  const [{ made }] = await sql<{ made: boolean }>(`
    with ins as (insert into public.brain_snapshot (id, data) values (1, jsonb_build_object('decisions', jsonb_build_array(${dec})))
                 on conflict (id) do nothing returning true as made)
    select coalesce((select made from ins), false) as made`);
  if (!made) await sql(`update public.brain_snapshot set data = jsonb_set(data, '{decisions}',
      coalesce(case when jsonb_typeof(data->'decisions') = 'array' then data->'decisions' end, '[]'::jsonb) || jsonb_build_array(${dec})) where id = 1`);
  try {
    const page = await ownerHome(as);
    await expect(page.locator('#main')).not.toContainText(text);
    await goTab(page, 'Remote', phone);
    await expect(page.locator('#ck-decisions')).toContainText(text);
  } finally {
    if (made) await sql(`delete from public.brain_snapshot where id = 1 and data->'decisions'->0->>'key' = ${lit(key)}`);
    else await sql(`update public.brain_snapshot set data = jsonb_set(data, '{decisions}',
        coalesce((select jsonb_agg(d) from jsonb_array_elements(data->'decisions') d where d->>'key' <> ${lit(key)}), '[]'::jsonb)) where id = 1`);
  }
});

test('master calendar: a name chip shows one person only', async ({ as }) => {
  const page = await ownerHome(as);
  const master = page.locator('#cc-master');
  await master.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Agenda' }).click();
  const rows = master.getByRole('button').filter({ hasText: / – / });
  const all = await rows.count();
  await master.getByRole('group', { name: 'Show one person' }).getByRole('button', { name: /^E2E Crew One/ }).click();
  await expect(master.getByRole('group', { name: 'Show one person' }).getByRole('button', { name: /^E2E Crew One/ })).toHaveAttribute('aria-pressed', 'true');
  const only = await rows.allTextContents();
  expect(only.length).toBeGreaterThan(0);
  expect(only.length).toBeLessThanOrEqual(all);
  for (const t of only) expect(t, 'row without E2E Crew One').toContain('E2E Crew One');
});

test('Focus layout hides Sales', async ({ as, phone }) => {
  const page = await ownerHome(as);
  await expect(page.locator('#cc-sales')).toBeVisible();
  await goTab(page, 'Me', phone);
  await page.getByRole('button', { name: 'Focus', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Focus', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await goTab(page, 'Home', phone);
  await showCommand(page);
  await expect(page.locator('#cc-sales')).toHaveCount(0);
  await expect(page.locator('#cc-money')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Command sections' }).getByRole('button', { name: 'Sales', exact: true })).toHaveCount(0); // "Sales desk" stays (F25)
});
