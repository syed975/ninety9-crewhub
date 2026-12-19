// Job brief (0048, F30). Zuhayr edits a shoot's brief on its shoot page (with the on-site
// contact). Crew one holds the shoot part: Jobs shows "Brief updated", and the shoot page's What
// to do has the contact (the badge goes once opened). Its Inbox notification opens the shoot
// page at the brief (0051). Crew two isn't on the shoot; its edit
// part is open to grab: the contact never reaches them (page, open jobs, API, table).
// Its own shoot, removed at the end.
import { test, expect, title, toast, ready, goTab, fold, pageText } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, sql, tag } from './staging';

const NAME = 'Dana Fixture';
const PHONE = '(214) 555-0148';

async function briefShoot(job: string): Promise<{ id: string }> {
  const me = account('crew1').personId!;
  // Shoot part held by crew one since an hour ago (the brief edit comes after: "updated"),
  // plus an open edit part, so the job shows in crew two's open jobs.
  const [r] = await sql<{ id: string }>(`
    with c as (select id from public.clients where name = 'Maple Grove Dental' limit 1),
    s as (insert into public.shoots (client_id, title, kind, day, start_time, end_time, place, status, est_hours, slack_posted_at)
          select c.id, ${lit(job)}, 'Video', ${lit(day(6))}, '10 AM', '12 PM', '880 Main St, Frisco', 'scheduled', 2, now() from c
          returning id, client_id),
    g as (select gen_random_uuid() as gid),
    a as (insert into public.tickets (shoot_id, client_id, group_id, part, kind, title, day, start_time, end_time, place, est_hours, status,
                                      person_id, grabbed_at, posted_at, grab_announced_at, reminded_at)
          select s.id, s.client_id, g.gid, 'shoot', 'Video', ${lit(job)}, ${lit(day(6))}, '10 AM', '12 PM', '880 Main St, Frisco', 2, 'grabbed',
                 ${lit(me)}, now() - interval '1 hour', now(), now(), now() from s, g returning shoot_id),
    b as (insert into public.tickets (shoot_id, client_id, group_id, part, kind, title, due, est_hours, status, posted_at, grab_announced_at, reminded_at)
          select s.id, s.client_id, g.gid, 'edit', 'Editing', ${lit(job + ' – edit')}, ${lit(day(9))}, 3, 'open', now(), now(), now() from s, g)
    select shoot_id as id from a`);
  return r;
}
const dropShoot = (id: string) => sql(`delete from public.notifications where ref like ${lit('%' + id + '%')};
  delete from public.tickets where shoot_id = ${lit(id)}; delete from public.shoots where id = ${lit(id)}`);
const shootPage = async (page: Page, id: string, job: string) => {
  await page.goto(`/?tab=shoots&shoot=${id}`);
  await expect(page.getByRole('heading', { name: job, exact: true })).toBeVisible();
  await ready(page);
};

test('brief: owner edits it; crew on the shoot get What to do with the contact and "Brief updated"; others never see the contact', async ({ as, phone }) => {
  const job = `E2E brief ${tag()}`;
  const { id } = await briefShoot(job);
  const pages: Page[] = [];
  try {
    // Owner: the shoot page's Brief → When and where → contact → Save brief.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await shootPage(owner, id, job);
    const sec = owner.locator('#sec-brief');
    await expect(sec.getByRole('heading', { name: 'Brief', exact: true })).toBeVisible();
    await fold(sec, 'When and where').click();
    await sec.getByLabel('On-site contact').fill(NAME);
    await sec.getByLabel('Contact phone').fill(PHONE);
    await sec.getByRole('button', { name: 'Save brief' }).click();
    await expect(toast(owner)).toContainText('Brief saved.');
    const [saved] = await sql<{ name: string; phone: string; edited: boolean }>(`
      select c.name, c.phone, b.edited_at is not null as edited from public.job_briefs b
        join public.job_brief_contacts c on c.brief_id = b.id where b.shoot_id = ${lit(id)}`);
    expect(saved).toEqual({ name: NAME, phone: PHONE, edited: true });

    // Crew one (holds the shoot part): Jobs → To shoot card says Brief updated; What to do has the contact.
    const crew = await as('crew1');
    pages.push(crew);
    await expect(title(crew)).toHaveText('Home');
    await goTab(crew, 'Jobs', phone);
    const card = crew.locator('#sec-shoot .job').filter({ hasText: job }).first();
    await expect(card.getByText('Brief updated')).toBeVisible();
    await expect(card.getByRole('button', { name: 'What to do' })).toBeVisible();
    // The "Brief updated" notification (0051 exact link) opens the shoot page at its brief.
    await goTab(crew, 'Inbox', phone);
    await crew.getByRole('button').filter({ hasText: 'Brief updated' }).filter({ hasText: job }).first().click();
    await expect(crew.getByRole('heading', { name: job, exact: true })).toBeVisible();
    await ready(crew);
    const todo = crew.locator('#sec-brief');
    await expect(todo).toBeInViewport();
    await expect(todo.getByRole('heading', { name: 'What to do' })).toBeVisible();
    // (The badge itself was checked on the Jobs card: opening the page marks it seen, and a
    // second draw of the page can already come back without it.)
    await expect(todo).toContainText(NAME);
    await expect(todo).toContainText(PHONE);
    // Opening it clears the badge.
    await expect.poll(async () => (await sql<{ n: number }>(`select count(*)::int as n from public.job_brief_seen x join public.job_briefs b on b.id = x.brief_id
      where b.shoot_id = ${lit(id)} and x.person_id = ${lit(account('crew1').personId)} and x.seen_version >= b.version`))[0].n, { timeout: 15_000 }).toBe(1);
    await crew.reload();
    await ready(crew);
    await expect(crew.locator('#sec-brief').getByText('Brief updated')).toHaveCount(0);

    // Crew two (not on it, its edit part is open to grab): no contact anywhere.
    const other = await as('crew2');
    pages.push(other);
    await expect(title(other)).toHaveText('Home');
    // Crew two can't see crew one's shoot part, so the open edit part is an edit job for them:
    // Jobs → To edit → Open to grab.
    await goTab(other, 'Jobs', phone);
    await other.getByRole('tablist', { name: 'Jobs' }).getByRole('tab', { name: /^To edit/ }).click();
    await ready(other);
    const openText = await pageText(other);
    expect(openText, 'open jobs show the job').toContain(job.toLowerCase());
    expect(openText, 'contact name in open jobs').not.toContain(NAME.toLowerCase());
    expect(openText, 'contact phone in open jobs').not.toContain('555-0148');
    await shootPage(other, id, job);
    const page2 = await pageText(other);
    expect(page2, 'contact name on the shoot page for crew not on it').not.toContain(NAME.toLowerCase());
    expect(page2).not.toContain('555-0148');
    const [{ bid }] = await sql<{ bid: string }>(`select id as bid from public.job_briefs where shoot_id = ${lit(id)}`);
    const api = await other.evaluate(async ([sid, b]) => {
      type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown }>;
        from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => Promise<{ data: unknown[] | null }> } } };
      const sb = (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase;
      return { brief: JSON.stringify((await sb.rpc('job_brief', { shoot: sid })).data ?? null),
        rows: ((await sb.from('job_brief_contacts').select('*').eq('brief_id', b)).data ?? []).length };
    }, [id, bid] as const);
    expect(api.brief, 'job_brief for crew not on the shoot').not.toContain('555-0148');
    expect(api.brief).not.toContain(NAME);
    expect(api.rows, 'crew two reading job_brief_contacts').toBe(0);
  } finally {
    // Close crew pages first: deleting the shoot makes an open What to do redraw and call
    // brief_seen on a brief that is no longer theirs (a 400 that isn't part of this test).
    for (const p of pages) await p.context().close();
    await dropShoot(id);
  }
});
