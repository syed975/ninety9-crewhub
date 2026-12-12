// Command on Zuhayr's Home (0034, F15/F16): owner-only data, Undo on decisions and tasks, the
// master calendar's person chips, and the Focus layout.
import { test, expect, title, ready, toast, undo, goTab, fold } from './app';
import type { Page } from '@playwright/test';
import { FIXTURE_TASKS, lit, resetFixtureTasks, sql, tag } from './staging';

const SECTIONS = ['overview', 'decisions', 'tasks', 'schedule', 'crew', 'sales', 'money', 'brainmap', 'you'];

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

test('cc_decide with Undo: the decision goes back to waiting', async ({ as }) => {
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
    const card = page.locator('#cc-decisions').getByText(text).locator('xpath=ancestor::*[.//button[normalize-space()="Yes"]][1]');
    await card.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(toast(page)).toContainText('Answered: Yes');
    await undo(page).click();
    await expect(toast(page)).toContainText('Undone.');
    await expect(page.locator('#cc-decisions').getByRole('button', { name: 'Yes', exact: true }).first()).toBeVisible();
    await page.waitForTimeout(7_000);
    const [{ n }] = await sql<{ n: number }>(`select count(*)::int as n from public.office_answers where decision_key = ${lit(key)}`);
    expect(n, 'answer saved despite Undo').toBe(0);
  } finally {
    await sql(`delete from public.office_answers where decision_key = ${lit(key)}`);
    if (made) await sql(`delete from public.brain_snapshot where id = 1 and data->'decisions'->0->>'key' = ${lit(key)}`);
    else await sql(`update public.brain_snapshot set data = jsonb_set(data, '{decisions}',
        coalesce((select jsonb_agg(d) from jsonb_array_elements(data->'decisions') d where d->>'key' <> ${lit(key)}), '[]'::jsonb)) where id = 1`);
  }
});

// Fixed tasks from supabase/fixtures/0034_command_center.sql (seeded, reset before each test).
// A tick moves the row out of "Your move" into the closed "Done · n" fold at once, with Undo
// for 5 s; the server call (cc_task_done) only goes out when the toast closes.
const tasks = (page: Page) => page.locator('#cc-tasks');
const openBox = (page: Page, t: string) => tasks(page).getByRole('checkbox', { name: `Done: ${t}`, exact: true });
const doneBox = (page: Page, t: string) => tasks(page).getByRole('checkbox', { name: `Not done: ${t}`, exact: true });
const ticked = async (key: string) =>
  (await sql<{ done: boolean; title: string }>(`select done, title from public.office_task_done where task_key = ${lit(key)}`))[0] ?? null;

test('task tick with Undo changes nothing on the server', async ({ as }) => {
  const t = FIXTURE_TASKS.todo;
  await resetFixtureTasks();
  try {
    const page = await ownerHome(as);
    await expect(openBox(page, t.title)).not.toBeChecked();
    await openBox(page, t.title).click();
    await expect(toast(page)).toContainText(`Done: ${t.title}`);
    await undo(page).click(); // well inside the 5 s window: only local checks before this
    await expect(toast(page)).toContainText('Undone.');
    await expect(openBox(page, t.title)).not.toBeChecked(); // back in Your move
    await page.waitForTimeout(7_000); // past the window: a call would have gone out by now
    expect(await ticked(t.key), 'tick saved despite Undo').toBeNull();
    await page.reload();
    await showCommand(page);
    await expect(openBox(page, t.title)).not.toBeChecked();
  } finally {
    await resetFixtureTasks();
  }
});

test('task tick without Undo is saved and moves the task to Done', async ({ as }) => {
  const t = FIXTURE_TASKS.brain;
  await resetFixtureTasks();
  try {
    const page = await ownerHome(as);
    await openBox(page, t.title).click();
    await expect(toast(page)).toContainText(`Done: ${t.title}`);
    await expect(openBox(page, t.title)).toHaveCount(0); // left Your move at once
    // cc_task_done goes out when the toast closes; the title comes from the brain snapshot.
    await expect.poll(() => ticked(t.key), { timeout: 20_000 }).toEqual({ done: true, title: t.title });
    await page.reload();
    await showCommand(page);
    // Command can draw twice after a load (data, then realtime), which closes the fold again:
    // open it until the box shows.
    await expect(async () => {
      const f = fold(tasks(page), 'Done ·');
      if (!(await f.evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) await f.click();
      await expect(doneBox(page, t.title)).toBeChecked({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  } finally {
    await resetFixtureTasks();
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
