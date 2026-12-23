// Crew: log hours, ask Zuhayr (grabbing a job is in home.spec.ts); owner replies on Crew hub and approves on Pay.
// Crew never see owner tabs, other people's pay or client prices.
// Every row a test makes is tagged "E2E ... <tag>" and removed at the end.
import { test, expect, title, goTab, toast, ready, checkLayout, eachTab, navLabels } from './app';
import { lit, sql, tag } from './staging';

test('crew logs hours and asks Zuhayr; owner replies and approves the hours', async ({ as, phone }) => {
  const t = tag();
  const note = `E2E hours ${t}`, ask = `E2E request ${t}`, reply = `E2E reply ${t}`;
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');

    await goTab(crew, 'Hours', phone);
    const log = crew.locator('#sec-log');
    await log.locator('summary').click(); // "Log hours by hand" is folded
    await log.getByLabel('Hours', { exact: true }).fill('1.5');
    await log.getByLabel('What you did', { exact: true }).fill(note);
    await log.getByRole('button', { name: 'Log hours' }).click();
    await expect(toast(crew)).toContainText('Logged 1.5h.');
    await expect(crew.locator('#sec-week .sheet-entry', { hasText: note })).toContainText('Pending');

    await goTab(crew, 'Me', phone);
    await crew.getByLabel("What it's about", { exact: true }).selectOption('Gear');
    await crew.getByLabel('What do you need?', { exact: true }).fill(ask);
    await crew.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(toast(crew)).toContainText('Sent to Zuhayr.');

    // Owner answers on Crew hub → Ask Zuhayr.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Crew hub', phone);
    const need = owner.locator('#sec-requests .job', { hasText: ask });
    await need.getByRole('textbox').fill(reply);
    await need.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(toast(owner)).toContainText('Reply sent.');

    // Owner approves the hours on Pay.
    await goTab(owner, 'Pay', phone);
    const line = owner.locator('.job .row', { hasText: note });
    await line.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(toast(owner)).toContainText('Approved');
    await expect(owner.locator('.job .row', { hasText: note }).locator('.chip')).toHaveText('Approved');

    // Crew sees the reply on Me, and a notification in Inbox (0021 notify_reply).
    await goTab(crew, 'Home', phone);
    await goTab(crew, 'Me', phone);
    await expect(crew.locator('.row', { hasText: ask })).toContainText(`Reply: ${reply}`);
    await goTab(crew, 'Inbox', phone);
    await expect(crew.getByRole('button').filter({ hasText: reply })).toContainText('replied');

    const [db] = await sql<{ status: string }>(
      `select p.status from public.hours h join public.hours_pay p on p.hours_id = h.id where h.note = ${lit(note)}`);
    expect(db.status).toBe('approved');
  } finally {
    await sql(`delete from public.hours where note = ${lit(note)}; delete from public.needs where body = ${lit(ask)}`);
  }
});

test('crew never see owner tabs, other pay or client prices', async ({ as, phone }) => {
  const page = await as('crew1');
  await expect(title(page)).toHaveText('Home');
  await ready(page);
  await checkLayout(page, phone, ['Home', 'Schedule', 'Jobs', 'Me']);
  const labels = await navLabels(page);
  for (const l of ['Command', 'Crew hub', 'Hub', 'Posts', 'Office', 'Booking intake', 'Pay', 'Payroll', 'Quotes', 'People', 'Settings', 'Log', 'Creative']) expect(labels).not.toContain(l);

  // "$" only where it's their own pay: Hours, and Home's "This week" card (my_week, own rows).
  await eachTab(page, phone, (label, text) => {
    if (label !== 'Hours' && label !== 'Home') expect(text, `"$" on crew ${label}`).not.toContain('$');
    // Home: the only "$" is their own "est. pay this week" (F10). No booked $, no client prices.
    if (label === 'Home') {
      for (const m of text.match(/\$[\d,.]+[^$]{0,40}/g) ?? []) expect(m, '"$" on crew Home that is not their own est. pay').toMatch(/^\$[\d,.]+\s*est\. pay this week/);
      expect(text, 'booked $ on crew Home').not.toMatch(/booked \$/);
    }
    if (label === 'Hours' || label === 'Home') {
      for (const other of ['Jordan Ellis', 'Priya Raman', 'Marcus Hale', 'Lena Ortiz', 'Sam Whitaker', 'Noor Haddad', 'E2E Crew Two']) {
        expect(text, `${other} on crew ${label}`).not.toContain(other.toLowerCase());
      }
    }
  });

  // Links to owner tabs fall back to the crew home.
  for (const tab of ['hub', 'pay', 'payroll', 'quote', 'office', 'booking', 'people', 'settings', 'dash', 'crewhub']) {
    await page.goto(`/?tab=${tab}`);
    await expect(title(page)).toHaveText('Home');
    await ready(page);
  }
});
