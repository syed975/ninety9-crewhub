// Time and pay (0022): clock in/out makes a pending timesheet entry; the owner closes a pay
// period on Payroll and crew see only their own statement.
import { test, expect, title, goTab, toast, ready, pageText, answer, goOffline } from './app';
import { account, lit, sql, tag } from './staging';

const crew1 = () => account('crew1').personId!;
const crew2 = () => account('crew2').personId!;

test('crew clock in and out (clock out asks once); the timesheet shows a pending entry', async ({ as, phone }) => {
  const clean = `
    delete from public.hours where id in (select hours_id from public.time_clock where person_id = ${lit(crew1())});
    delete from public.time_clock where person_id = ${lit(crew1())};`;
  await sql(clean);
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await goTab(page, 'Hours', phone);
    const card = page.locator('#sec-clock');
    if (await card.locator('select').count()) await card.locator('select').selectOption(''); // no job
    await card.getByRole('button', { name: 'Clock in' }).click();
    await expect(toast(page)).toContainText('Clocked in.');
    await expect(page.locator('#sec-clock')).toContainText('Clocked in');

    // Under 8 minutes logs nothing, so start the running clock an hour earlier.
    await sql(`update public.time_clock set started_at = now() - interval '62 minutes'
                where person_id = ${lit(crew1())} and ended_at is null`);
    // Clock out asks once (bottom sheet). Cancel keeps the clock running.
    await page.locator('#sec-clock').getByRole('button', { name: 'Clock out' }).click();
    await answer(page, 'Cancel');
    const [still] = await sql<{ open: boolean }>(`select exists (select 1 from public.time_clock
      where person_id = ${lit(crew1())} and ended_at is null) as open`);
    expect(still.open).toBe(true);
    await page.locator('#sec-clock').getByRole('button', { name: 'Clock out' }).click();
    await answer(page, 'Clock out');
    await expect(toast(page)).toContainText('Clocked out. 1h logged for approval.');

    const [h] = await sql<{ note: string; hours: string; paid: boolean }>(`
      select h.note, h.hours::text, exists (select 1 from public.hours_pay p where p.hours_id = h.id) as paid
        from public.time_clock c join public.hours h on h.id = c.hours_id where c.person_id = ${lit(crew1())}`);
    expect(Number(h.hours)).toBe(1);
    expect(h.paid).toBe(false); // no hours_pay row = pending
    await expect(page.locator('#sec-week .sheet-entry', { hasText: h.note })).toContainText('Pending');
  } finally {
    await sql(clean);
  }
});

test('owner closes a pay period; crew see only their own statement', async ({ as, phone }) => {
  const t = tag();
  const note = `E2E period ${t}`, hnote = `E2E hours ${t}`;
  // A one-day period far in the past (1995–2004), so it never overlaps a real one and closing
  // it can only take the approved hours made here: Crew One 2h at $25 ($50), Crew Two 3.75h at
  // $31 ($116.25, an amount that can't come from anything else on Crew One's screen).
  const d = new Date(Date.UTC(1995, 0, 1) + Math.floor(Math.random() * 3650) * 864e5).toISOString().slice(0, 10);
  const cleanup = `begin;
    select set_config('crewhub.payroll', 'on', true);
    delete from public.hours where note = ${lit(hnote)};
    delete from public.pay_periods where note = ${lit(note)};
    commit;`;
  await sql(`
    insert into public.pay_periods (start_date, end_date, note) values (${lit(d)}, ${lit(d)}, ${lit(note)});
    with h as (insert into public.hours (person_id, date, hours, note)
               values (${lit(crew1())}, ${lit(d)}, 2, ${lit(hnote)}), (${lit(crew2())}, ${lit(d)}, 3.75, ${lit(hnote)})
               returning id, person_id)
    insert into public.hours_pay (hours_id, status, rate_at_time)
    select id, 'approved', case when person_id = ${lit(crew2())} then 31 else 25 end from h;`);
  try {
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Payroll', phone);
    const card = owner.locator('.job.period', { hasText: note });
    await card.getByRole('button', { name: 'Close period' }).click(); // confirm() accepted by the fixture
    await expect(toast(owner)).toContainText('closed.');
    const closed = owner.locator('.job.period', { hasText: note });
    await expect(closed).toContainText('Closed, not paid');
    await expect(closed).toContainText('E2E Crew One');
    await expect(closed).toContainText('E2E Crew Two');

    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await goTab(crew, 'Hours', phone);
    const statements = crew.locator('#sec-statements');
    await expect(statements).toContainText('2h');
    await expect(statements).toContainText('$50');
    const text = await pageText(crew);
    expect(text).not.toContain('e2e crew two');
    expect(text).not.toContain('116.25');
    expect(text).not.toContain('3.75h');
  } finally {
    await sql(cleanup);
  }
});

test('offline clock in is saved on the phone and sent when back online', async ({ as, phone }) => {
  const clean = `
    delete from public.hours where id in (select hours_id from public.time_clock where person_id = ${lit(crew1())});
    delete from public.time_clock where person_id = ${lit(crew1())};`;
  await sql(clean);
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await goTab(page, 'Hours', phone);
    const card = page.locator('#sec-clock');
    if (await card.getByLabel('Job').count()) await card.getByLabel('Job').selectOption('');

    await goOffline(page, true);
    await card.getByRole('button', { name: 'Clock in' }).click();
    await expect(toast(page)).toContainText('Saved, will send when online.');
    await expect(page.getByText('Saved on this phone. Sends when you are back online.')).toBeVisible();
    const open = async () => (await sql<{ n: number }>(`select count(*)::int as n from public.time_clock
      where person_id = ${lit(crew1())} and ended_at is null`))[0].n;
    expect(await open()).toBe(0); // nothing reached the server yet

    await goOffline(page, false); // the outbox sends on 'online'
    await expect.poll(open, { timeout: 20_000 }).toBe(1);
  } finally {
    await sql(clean);
  }
});
