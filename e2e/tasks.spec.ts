// Crew tasks (0036): Zuhayr gives a task in the New task sheet (Jobs → All tickets); the crew
// member sees it in Home's Needs you and taps Done (undoable for 5 s: Undo puts it back and
// sends nothing; the next Done sticks). Crew B can't see or tick A's task.
import { test, expect, title, toast, ready, goTab, rowWith, undo, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, sql, tag } from './staging';

const status = async (name: string) =>
  (await sql<{ status: string }>(`select status from public.crew_tasks where title = ${lit(name)}`))[0]?.status ?? null;

/** The task's row in Home → Needs you (the row that has its Done button). */
const needRow = (page: Page, name: string) => rowWith(page.locator('#main'), name, 'Done');

test('owner gives a task; crew tick Done, Undo puts it back, the next Done sticks; crew B never see it', async ({ as, phone }) => {
  const name = `E2E task ${tag()}`;
  const me = account('crew1').personId!;
  try {
    // Owner: Jobs → All tickets → New task.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Jobs', phone);
    await owner.getByRole('tablist', { name: 'Jobs' }).getByRole('tab', { name: /^All tickets/ }).click();
    await ready(owner);
    await owner.locator('#sec-tasks').getByRole('button', { name: 'New task' }).click();
    const sheet = owner.getByRole('dialog', { name: 'New task' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Send task' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Say what the task is.');
    await sheet.getByLabel('Task', { exact: true }).fill(name);
    await sheet.getByRole('button', { name: 'Send task' }).click();
    await expect(sheet.getByRole('alert')).toHaveText("Pick who it's for.");
    await sheet.getByLabel('Who').selectOption(me);
    await sheet.getByLabel('Due').fill(day(1));
    await sheet.getByLabel('Note').fill('Bring the long lens back to the studio.');
    await sheet.getByRole('button', { name: 'Send task' }).click();
    await expect(sheet).toBeHidden();
    await expect(toast(owner)).toContainText('Sent to E2E.');
    const [row] = await sql<{ person_id: string; due: string; status: string; by_owner: boolean }>(`
      select k.person_id, k.due::text as due, k.status, k.created_by = ${lit(account('owner').personId)} as by_owner
        from public.crew_tasks k where k.title = ${lit(name)}`);
    expect(row).toEqual({ person_id: me, due: day(1), status: 'open', by_owner: true });
    await expect(owner.locator('#sec-tasks')).toContainText(name);

    // Crew B: not on Home, not readable, can't tick it.
    const crew2 = await as('crew2');
    await expect(title(crew2)).toHaveText('Home');
    await ready(crew2);
    await expect(crew2.locator('#main')).not.toContainText(name);
    const peek = await crew2.evaluate(async (t) => {
      type Sb = { from: (x: string) => { select: (c: string) => { eq: (c: string, v: string) => Promise<{ data: unknown[] | null }> } } };
      return ((await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from('crew_tasks').select('id').eq('title', t)).data ?? []).length;
    }, name);
    expect(peek, "crew B reading A's task").toBe(0);
    const [{ id }] = await sql<{ id: string }>(`select id from public.crew_tasks where title = ${lit(name)}`);
    const tickB = await expectConsole(crew2, /status of 400/, () => crew2.evaluate(async (task) => {
      type Sb = { rpc: (f: string, a: object) => Promise<{ error: { message: string } | null }> };
      return (await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc('set_task_done', { task, done: true })).error?.message ?? null;
    }, id));
    expect(tickB).toContain('NOT_YOURS');
    expect(await status(name)).toBe('open');

    // Crew A: Needs you → Done → Undo: back on the list, nothing sent.
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await ready(crew);
    await expect(needRow(crew, name)).toContainText('Bring the long lens');
    await needRow(crew, name).getByRole('button', { name: 'Done' }).click();
    await expect(toast(crew)).toContainText(`Done: ${name}`);
    await undo(crew).click();
    await expect(toast(crew)).toContainText('Undone.');
    await expect(needRow(crew, name).getByRole('button', { name: 'Done' })).toBeEnabled();
    await crew.waitForTimeout(7_000); // past the Undo window
    expect(await status(name), 'task done despite Undo').toBe('open');

    // Done again, no Undo: saved, and gone from Needs you after a reload.
    await needRow(crew, name).getByRole('button', { name: 'Done' }).click();
    await expect(toast(crew)).toContainText(`Done: ${name}`);
    await expect.poll(() => status(name), { timeout: 20_000 }).toBe('done');
    await crew.reload();
    await ready(crew);
    await expect(crew.locator('#main').getByText(name)).toHaveCount(0);
  } finally {
    await sql(`delete from public.notifications where ref in (select 'task:' || id from public.crew_tasks where title = ${lit(name)})
                 or ref in (select 'taskdone:' || id from public.crew_tasks where title = ${lit(name)});
               delete from public.crew_tasks where title = ${lit(name)}`);
  }
});
