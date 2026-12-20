// Partner (Huzaifa's role): lands on Home, and sees no money anywhere while
// settings.partner_money is off (the seed turns it off).
import { test, expect, title, ready, checkLayout, eachTab, navLabels, pageText, goTab, noOverflow } from './app';

// "$", or wording that only appears next to money.
const MONEY = /\$|\/h\b|estimated pay|pay owed|hourly rate|rate not set/i;

test('partner lands on Home and sees no money on any screen', async ({ as, phone }) => {
  const page = await as('partner');
  await expect(title(page)).toHaveText('Home');
  await ready(page);
  await checkLayout(page, phone, ['Home', 'Schedule', 'Edits', 'Crew']);
  const labels = await navLabels(page);
  // Quotes and Payroll hold client prices and pay: hidden while partner_money is off.
  for (const l of ['Command', 'Crew hub', 'Office', 'Pay', 'Payroll', 'Quotes', 'People', 'Settings', 'Log']) expect(labels).not.toContain(l);
  expect(labels).toContain('Booking intake');

  await eachTab(page, phone, (label, text) => {
    expect(text.match(MONEY)?.[0], `money on partner ${label}`).toBeUndefined();
  });

  // A crew member's team page, opened from the Hub.
  await goTab(page, 'Posts', phone); // F68: Hub is called Posts
  await page.locator('.member', { hasText: 'E2E Crew One' }).getByRole('button', { name: 'Open page' }).click();
  await expect(title(page)).toHaveText('Team page');
  await ready(page);
  await noOverflow(page, phone, 'Team page');
  expect((await pageText(page)).match(MONEY)?.[0], 'money on a team page').toBeUndefined();

  // Links to Pay, Payroll and Quotes fall back to Home.
  for (const tab of ['pay', 'payroll', 'quote', 'office']) {
    await page.goto(`/?tab=${tab}`);
    await expect(title(page)).toHaveText('Home');
  }
});

test('partner: Booking intake without budget, Deal Desk notes or contact details', async ({ as, phone }) => {
  const page = await as('partner');
  await expect(title(page)).toHaveText('Home');
  await goTab(page, 'Booking intake', phone);
  const card = page.locator('.bintake', { hasText: 'Pat Lee' });
  await expect(card).toContainText('Open house evening');
  const text = await pageText(page);
  for (const secret of ['Budget', '2,000', '2,400', 'Deal Desk:', 'pat.lee@example.test', '214-555-0142', 'Sam at the front desk', 'Parking in the back']) {
    expect(text, `partner sees "${secret}"`).not.toContain(secret.toLowerCase());
  }
  await expect(page.getByRole('button', { name: 'Make quote' })).toHaveCount(0);

  // RLS: the private table returns nothing to the partner even when asked directly.
  const rows = await page.evaluate(async () => {
    type Sb = { from: (t: string) => { select: (c: string) => Promise<{ data: unknown[] | null }> } };
    const { data } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from('booking_intake_private').select('*');
    return data?.length ?? 0;
  });
  expect(rows).toBe(0);
});
