// Shoot pages and offers (0020): crew open today's shoot from Home and check in; owner
// offers an open part to a crew member, who accepts it on Home (Offered to you).
import { test, expect, title, toast, ready, goTab, rowWith, undo } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, resetTodayShoot, sql, tag } from './staging';

test("crew opens today's shoot from Home and checks in", async ({ as }) => {
  const me = account('crew1').personId!;
  const s = await resetTodayShoot();
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    await page.getByRole('button', { name: s.title }).first().click(); // Home: Next up / Today
    await expect(page.getByRole('heading', { name: s.title, exact: true })).toBeVisible();
    await ready(page);
    await page.locator('#sec-checkin').getByRole('button', { name: "I'm here" }).click();
    await expect(toast(page)).toContainText('Checked in.');
    await expect(page.locator('#sec-checkin')).toContainText('Checked in at');
    const [db] = await sql<{ here: boolean; status: string }>(`
      select r.checked_in_at is not null as here, t.status from public.rsvps r
        join public.tickets t on t.shoot_id = r.shoot_id and t.person_id = r.person_id and t.part = 'shoot'
       where r.shoot_id = ${lit(s.id)} and r.person_id = ${lit(me)}`);
    expect(db).toEqual({ here: true, status: 'in_progress' });
  } finally {
    await resetTodayShoot(); // next run checks in again
  }
});

// Its own shoot, 5 days out, one open shoot part. Marked posted so Slack never sees it.
async function offerShoot(job: string): Promise<string> {
  const [{ id }] = await sql<{ id: string }>(`
    with c as (select id from public.clients where name = 'Maple Grove Dental' limit 1),
    s as (insert into public.shoots (client_id, title, kind, day, start_time, end_time, place, status, est_hours, slack_posted_at)
          select c.id, ${lit(job)}, 'Video', ${lit(day(5))}, '10 AM', '1 PM', '880 Main St, Frisco', 'scheduled', 3, now() from c
          returning id, client_id)
    insert into public.tickets (shoot_id, client_id, part, kind, title, day, start_time, end_time, place, est_hours, status,
                                posted_at, grab_announced_at, reminded_at)
    select s.id, s.client_id, 'shoot', 'Video', ${lit(job)}, ${lit(day(5))}, '10 AM', '1 PM', '880 Main St, Frisco', 3, 'open', now(), now(), now()
      from s returning shoot_id as id`);
  return id;
}
const dropShoot = (id: string) => sql(`delete from public.tickets where shoot_id = ${lit(id)}; delete from public.shoots where id = ${lit(id)}`);
const state = async (shootId: string) => (await sql<{ status: string; mine: boolean; offer: string }>(`
  select t.status, coalesce(t.person_id = ${lit(account('crew1').personId)}, false) as mine, o.status as offer
    from public.tickets t join public.ticket_offers o on o.ticket_id = t.id where t.shoot_id = ${lit(shootId)}`))[0];

// Crew: Jobs → Offers → Accept. Accept is undoable (F14): the call goes out after 5 seconds.
async function acceptOnJobs(page: Page, phone: boolean, job: string) {
  await goTab(page, 'Jobs', phone);
  await page.getByRole('tablist', { name: 'Jobs' }).getByRole('tab', { name: /^Offers/ }).click();
  await ready(page);
  await rowWith(page.locator('#main'), job, 'Accept').getByRole('button', { name: 'Accept' }).click();
  await expect(toast(page)).toContainText(`It's yours: ${job}`);
}

test('owner offers an open part; crew accept it and it goes through after the Undo window', async ({ as, phone }) => {
  const job = `E2E job ${tag()}`;
  const shootId = await offerShoot(job);
  try {
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await owner.goto(`/?tab=shoots&shoot=${shootId}`);
    await expect(owner.getByRole('heading', { name: job, exact: true })).toBeVisible();
    await ready(owner);
    const open = rowWith(owner.locator('#sec-open'), 'shoot', 'Offer');
    await open.getByLabel('Offer to').selectOption(account('crew1').personId!);
    await open.getByRole('button', { name: 'Offer', exact: true }).click();
    await expect(toast(owner)).toContainText('Offer sent.');

    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await acceptOnJobs(crew, phone, job);
    expect((await state(shootId)).offer).toBe('offered'); // not sent yet: Undo is still possible
    await expect.poll(() => state(shootId), { timeout: 15_000 }).toEqual({ status: 'grabbed', mine: true, offer: 'accepted' });
  } finally {
    await dropShoot(shootId);
  }
});

test('accept an offer, then Undo within 5 seconds: nothing changes on the server', async ({ as, phone }) => {
  const job = `E2E job ${tag()}`;
  const shootId = await offerShoot(job);
  await sql(`insert into public.ticket_offers (ticket_id, person_id, created_by, expires_at)
    select t.id, ${lit(account('crew1').personId)}, ${lit(account('owner').personId)}, now() + interval '4 days'
      from public.tickets t where t.shoot_id = ${lit(shootId)}`);
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await acceptOnJobs(crew, phone, job);
    await undo(crew).click();
    await expect(toast(crew)).toContainText('Undone.');
    await crew.waitForTimeout(7_000); // past the 5-second window
    expect(await state(shootId)).toEqual({ status: 'open', mine: false, offer: 'offered' });
  } finally {
    await dropShoot(shootId);
  }
});
