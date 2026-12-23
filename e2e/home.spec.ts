// Home (0030): crew land on Home; home_dashboard() gives crew no private client names and no
// one else's pay; Grab is off when a job clashes with a shoot they hold; Edit home order and
// hidden cards survive a reload; partner sees no $ until partner_money is on.
import { test, expect, title, goTab, toast, ready, checkLayout, eachTab } from './app';
import type { Page } from '@playwright/test';
import { account, dropJob, lit, makeJob, resetTodayShoot, sql, tag } from './staging';

const jobRow = (page: Page, job: string) =>
  page.locator('#sec-jobs').locator('div', { hasText: job }).filter({ has: page.getByRole('button', { name: /^Grab/ }) }).last();

test('crew land on Home and grab an open job there', async ({ as, phone }) => {
  const job = `E2E job ${tag()}`;
  await resetTodayShoot();
  await makeJob(job, 0, '9 PM', '10 PM'); // today, after the 10 AM–1 PM shoot: no clash
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    await checkLayout(page, phone, ['Home', 'Schedule', 'Jobs', 'Me']);
    await jobRow(page, job).getByRole('button', { name: 'Grab', exact: true }).click();
    await expect(toast(page)).toContainText(`It's yours: ${job}`);
    // Grab is undoable (F27): nothing is sent for 5 s, then it goes through.
    const row = async () => (await sql<{ status: string; mine: boolean | null }>(
      `select status, person_id = ${lit(account('crew1').personId)} as mine from public.tickets where title = ${lit(job)}`))[0];
    expect(await row(), 'sent before the Undo window closed').toEqual({ status: 'open', mine: null });
    await expect.poll(row, { timeout: 20_000 }).toEqual({ status: 'grabbed', mine: true });
  } finally {
    await dropJob(job);
  }
});

test('Grab is off with "Clashes with" when a job overlaps a shoot crew hold', async ({ as }) => {
  const job = `E2E job ${tag()}`;
  const shoot = await resetTodayShoot();
  await makeJob(job, 0, '11 AM', '12 PM'); // inside the 10 AM–1 PM shoot crew one holds
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    const row = jobRow(page, job);
    await expect(row).toContainText(`Clashes with ${shoot.title}`);
    await expect(row.getByRole('button', { name: /^Grab/ })).toBeDisabled();
  } finally {
    await dropJob(job);
  }
});

test("crew's Home payload: no private client names, no one else's pay", async ({ as }) => {
  const page = await as('crew1');
  await expect(title(page)).toHaveText('Home');
  const data = await page.evaluate(async () => {
    type Sb = { rpc: (f: string) => Promise<{ data: unknown; error: { message: string } | null }> };
    const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc('home_dashboard');
    if (error) throw new Error(error.message);
    return data as Record<string, unknown>;
  });
  const text = JSON.stringify(data);
  expect(text).not.toContain('Rivera'); // the seeded private client
  for (const other of ['Jordan Ellis', 'Priya Raman', 'Marcus Hale', 'Lena Ortiz', 'Sam Whitaker', 'Noor Haddad', 'E2E Crew Two']) {
    expect(text, `full name ${other}`).not.toContain(other);
  }
  // Money keys may only be their own: the week (my_week, 0022) and their pay summary.
  const money: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (/pay|rate|amount|owed|price|budget/i.test(k)) money.push(`${path}.${k}`);
      walk(x, `${path}.${k}`);
    }
  };
  walk(data, '');
  expect(money.filter((p) => !/^\.(week|pay)\b/.test(p)), 'money outside their own week / pay').toEqual([]);
});

test('Edit home: reorder and hide cards, kept after a reload', async ({ as }) => {
  const me = account('crew2').personId!;
  const reset = `update public.profiles set home_layout = null where person_id = ${lit(me)}`;
  await sql(reset);
  try {
    const page = await as('crew2');
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    await page.getByRole('button', { name: 'Edit home' }).click();
    await page.getByRole('button', { name: 'Move Today up' }).click(); // Today above Next up
    await page.getByRole('listitem').filter({ hasText: 'From Zuhayr' }).getByRole('button', { name: 'Hide' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(page)).toContainText('Home saved.');
    await expect(page.getByRole('heading', { name: 'From Zuhayr', level: 2 })).toHaveCount(0);
    await expect(page.getByText('1 hidden by you')).toBeVisible();

    await page.reload();
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    await expect(page.getByRole('heading', { name: 'From Zuhayr', level: 2 })).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit home' }).click();
    await expect(page.getByRole('listitem').first()).toContainText('Today');
    await expect(page.getByRole('listitem').filter({ hasText: 'From Zuhayr' }).getByRole('button', { name: 'Show' })).toBeVisible();
    const [row] = await sql<{ first: string; hidden: boolean }>(`select home_layout->'order'->>0 as first,
      (home_layout->'hidden') ? 'posts' as hidden from public.profiles where person_id = ${lit(me)}`);
    expect(row).toEqual({ first: 'day', hidden: true });
  } finally {
    await sql(reset);
  }
});

test('partner sees no $ until partner_money is on', async ({ as, phone }) => {
  const page = await as('partner');
  await expect(title(page)).toHaveText('Home');
  await eachTab(page, phone, (label, text) => expect(text, `$ on partner ${label}`).not.toContain('$'));
  try {
    await sql(`update public.settings set partner_money = true where id = 1`);
    await page.reload(); // lands on the last tab used this session
    await ready(page);
    await goTab(page, 'Pay', phone); // the tab only exists with partner_money on
    await expect(page.locator('#main')).toContainText('$');
  } finally {
    await sql(`update public.settings set partner_money = false where id = 1`);
  }
});
