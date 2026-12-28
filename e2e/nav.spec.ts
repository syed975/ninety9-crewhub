// Slate structure (0032): 4-tab bars per role, old links, the server clash check on grabs,
// owner-only assign_ticket(), and hub_counts() keeping money counts from crew.
import { test, expect, title, ready, checkLayout, goTab, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { account, dropJob, lit, makeJob, resetTodayShoot, sql, tag } from './staging';

const rpc = (page: Page, fn: string, args: object = {}) => page.evaluate(async ([f, a]) => {
  type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown; error: { message: string } | null }> };
  const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc(f as string, a as object);
  return { data, error: error?.message ?? null };
}, [fn, args] as const);

test('each role sees its 4 tabs', async ({ as, phone }) => {
  const bars: [Parameters<typeof as>[0], string[]][] = [
    ['owner', ['Home', 'Schedule', 'Pipeline', 'Team']],
    ['partner', ['Home', 'Schedule', 'Edits', 'Crew']],
    ['crew1', ['Home', 'Schedule', 'Jobs', 'Me']],
  ];
  for (const [who, bar] of bars) {
    const page = await as(who);
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    await checkLayout(page, phone, bar);
  }
  // Editor: crew who only edit (profile roles). Crew Two for this test, then back.
  const two = account('crew2').personId!;
  await sql(`update public.profiles set roles = '{Editing}' where person_id = ${lit(two)}`);
  try {
    const page = await as('crew2');
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    await checkLayout(page, phone, ['Home', 'Edits', 'Jobs', 'Me']);
  } finally {
    await sql(`update public.profiles set roles = '{Photo,Editing}' where person_id = ${lit(two)}`);
  }
});

test('old ?tab=shoots and ?tab=hub links land somewhere sensible', async ({ as }) => {
  const crew = await as('crew1');
  await expect(title(crew)).toHaveText('Home');
  await crew.goto('/?tab=shoots');
  await expect(title(crew)).toHaveText('Schedule');
  await crew.goto('/?tab=hub');
  await expect(title(crew)).toHaveText('Home'); // crew have no Hub since 0030

  const owner = await as('owner');
  await expect(title(owner)).toHaveText('Home');
  await owner.goto('/?tab=shoots');
  await expect(title(owner)).toHaveText('Schedule');
  await owner.goto('/?tab=hub');
  await expect(title(owner)).toHaveText('Posts'); // F68: Hub is called Posts
});

test('a clashing job shows "Clashes with" and no Grab on Jobs; the server refuses the grab too', async ({ as, phone }) => {
  const job = `E2E job ${tag()}`;
  const shoot = await resetTodayShoot();
  await makeJob(job, 0, '11 AM', '12 PM'); // inside crew one's 10 AM–1 PM shoot
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await goTab(page, 'Jobs', phone); // opens on To shoot (0036): my shoots, then open to grab
    // F27: the card says why up front and has no Grab button for the shoot.
    const card = page.locator('#sec-shoot .oj-clash').filter({ hasText: `Clashes with ${shoot.title} at 10 AM. You can't be on both.` }); // F27 adds the time
    await expect(card).toHaveCount(1);
    const cardBox = card.locator('xpath=ancestor::div[contains(concat(" ", @class, " "), " job ")][1]');
    await expect(cardBox).toContainText(job);
    await expect(cardBox.getByRole('button', { name: /^Grab/ })).toHaveCount(0);
    // Straight to the API: still refused (0032 trigger).
    const [{ id }] = await sql<{ id: string }>(`select id from public.tickets where title = ${lit(job)}`);
    const err = await expectConsole(page, /status of 400/, () => page.evaluate(async (t) => {
      type Sb = { rpc: (f: string, a: object) => Promise<{ error: { message: string } | null }> };
      return (await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc('grab_ticket', { ticket: t, with_edit: false })).error?.message ?? null;
    }, id));
    expect(err, 'grab_ticket on a clashing job').toContain('Clashes with');
    const [db] = await sql<{ status: string }>(`select status from public.tickets where title = ${lit(job)}`);
    expect(db.status).toBe('open');
  } finally {
    await dropJob(job);
  }
});

test("crew can't call assign_ticket; money counts are hidden for crew", async ({ as }) => {
  const job = `E2E job ${tag()}`;
  await makeJob(job, 5, '2 PM', '4 PM');
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    const [{ id }] = await sql<{ id: string }>(`select id from public.tickets where title = ${lit(job)}`);
    const r = await expectConsole(crew, /status of (400|401|403)/, () => rpc(crew, 'assign_ticket', { ticket: id, person: account('crew1').personId }));
    expect(r.error, 'assign_ticket as crew').not.toBeNull();
    const [db] = await sql<{ status: string }>(`select status from public.tickets where id = ${lit(id)}`);
    expect(db.status).toBe('open');

    const crewCounts = await rpc(crew, 'hub_counts');
    expect(crewCounts.error).toBeNull();
    expect((crewCounts.data as Record<string, unknown>).money ?? null, 'crew money counts').toBeNull();

    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    const ownerCounts = await rpc(owner, 'hub_counts');
    expect((ownerCounts.data as Record<string, unknown>).money, 'owner money counts').toBeTruthy();
  } finally {
    await dropJob(job);
  }
});
