// Call time "Got it" (0031): crew on a shoot confirm the call time; the owner sees
// "Confirmed: ..."; changing the call time asks them again.
import { test, expect, title, toast, ready, fold } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, sql, tag } from './staging';

const openShootPage = async (page: Page, id: string, name: string) => {
  await page.goto(`/?tab=shoots&shoot=${id}`);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await ready(page);
};

test('crew tap Got it on the call time; owner sees it; a new call time asks again', async ({ as }) => {
  const job = `E2E job ${tag()}`;
  // Its own shoot in 3 days, call 9 AM, held by E2E Crew One.
  const [{ id }] = await sql<{ id: string }>(`
    with c as (select id from public.clients where name = 'Northline Coffee Co.' limit 1),
    s as (insert into public.shoots (client_id, title, kind, day, start_time, end_time, call_time, place, status, est_hours, slack_posted_at)
          select c.id, ${lit(job)}, 'Photo', ${lit(day(3))}, '10 AM', '12 PM', '9 AM', '880 Main St, Frisco', 'scheduled', 2, now() from c
          returning id, client_id)
    insert into public.tickets (shoot_id, client_id, part, kind, title, day, start_time, end_time, est_hours, status, person_id, grabbed_at,
                                posted_at, grab_announced_at, reminded_at)
    select s.id, s.client_id, 'shoot', 'Photo', ${lit(job)}, ${lit(day(3))}, '10 AM', '12 PM', 2, 'grabbed', ${lit(account('crew1').personId)}, now(),
           now(), now(), now() from s
    returning shoot_id as id`);
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await openShootPage(crew, id, job);
    await expect(crew.locator('#sec-call')).toContainText('Call 9 AM');
    await crew.locator('#sec-call').getByRole('button', { name: 'Got it' }).click();
    await expect(toast(crew)).toContainText('Got it. Zuhayr can see you confirmed.');
    await expect(crew.locator('#sec-call')).toContainText('You confirmed at');

    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await openShootPage(owner, id, job);
    await expect(owner.locator('#sec-call')).toContainText('Confirmed: E2E');

    // Owner moves the call time: the confirm no longer counts.
    await fold(owner, 'Edit call time, parking and notes').click();
    await owner.getByLabel('Call time', { exact: true }).fill('8:30 AM');
    await owner.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(owner)).toContainText('Saved.');
    await expect(owner.locator('#sec-call')).toContainText('Not yet: E2E');

    await crew.reload();
    await expect(crew.getByRole('heading', { name: job, exact: true })).toBeVisible();
    await expect(crew.locator('#sec-call')).toContainText('The call time changed. Tap Got it again.');
    await expect(crew.locator('#sec-call').getByRole('button', { name: 'Got it' })).toBeEnabled();
  } finally {
    await sql(`delete from public.tickets where shoot_id = ${lit(id)}; delete from public.shoots where id = ${lit(id)}`);
  }
});
