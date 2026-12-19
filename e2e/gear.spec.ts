// Gear (0028): crew check out a free item for their own shoot and return it; crew never see
// another person's checkout rows (only "who has what" by first name).
import { test, expect, title, goTab, toast, ready, fold } from './app';
import { account, day, lit, sql, tag } from './staging';

test('crew check out free gear for their shoot and return it', async ({ as, phone }) => {
  const item = `E2E gear ${tag()}`;
  await sql(`insert into public.gear (name) values (${lit(item)})`);
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await goTab(page, 'Gear', phone);
    const free = page.locator('#sec-free').locator('.job', { hasText: item });
    await fold(free, 'Check out').click();
    await expect(free.getByLabel('Shoot for ' + item)).not.toHaveValue(''); // a shoot they hold
    await free.getByRole('button', { name: 'Check out', exact: true }).click();
    await expect(toast(page)).toContainText(`${item} checked out.`);
    const mine = page.locator('#sec-mine').locator('.job', { hasText: item });
    await expect(mine).toBeVisible();

    await fold(mine, 'Return').click();
    await mine.getByLabel('Condition of ' + item).fill('All good');
    await mine.getByRole('button', { name: 'Check in' }).click();
    await expect(toast(page)).toContainText(`${item} returned.`);
    await ready(page);
    await expect(page.locator('#sec-free')).toContainText(item);

    const [db] = await sql<{ back: boolean; mine: boolean; holder: string | null }>(`
      select c.back_at is not null as back, c.person_id = ${lit(account('crew1').personId)} as mine, g.holder_id as holder
        from public.gear_checkouts c join public.gear g on g.id = c.gear_id where g.name = ${lit(item)}`);
    expect(db).toEqual({ back: true, mine: true, holder: null });
  } finally {
    await sql(`delete from public.gear where name = ${lit(item)}`); // checkouts go with it
  }
});

test("crew can't see other crew's checkouts", async ({ as, phone }) => {
  const t = tag();
  const item = `E2E gear ${t}`, secret = `E2E private note ${t}`;
  const two = account('crew2').personId!;
  await sql(`
    with g as (insert into public.gear (name, holder_id) values (${lit(item)}, ${lit(two)}) returning id)
    insert into public.gear_checkouts (gear_id, person_id, due_back, note) select id, ${lit(two)}, ${lit(day(2))}, ${lit(secret)} from g`);
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await goTab(page, 'Gear', phone);
    const out = page.locator('#sec-out').locator('.job', { hasText: item });
    await expect(out).toBeVisible(); // who has what: item and first name only
    await expect(out.getByText(/^(Return|Check in)$/)).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(secret);

    const rows = await page.evaluate(async (name) => {
      type Q = { select: (c: string) => Promise<{ data: { gear_id: string; person_id: string }[] | null }> };
      const sb = (window as unknown as { __crewhubSupabase: { from: (t: string) => Q } }).__crewhubSupabase;
      const { data } = await sb.from('gear_checkouts').select('gear_id, person_id');
      return (data ?? []).map((r) => r.person_id);
    }, item);
    expect(rows.filter((p) => p !== account('crew1').personId), "other people's checkout rows").toEqual([]);
  } finally {
    await sql(`delete from public.gear where name = ${lit(item)}`);
  }
});
