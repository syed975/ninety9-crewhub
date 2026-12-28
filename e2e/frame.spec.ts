// Home frame (Slate, 0033): the crew smart button says Check in from 15 minutes before call;
// home_frame() gives the owner booked $ for the week and crew none.
import { test, expect, title, ready, toast } from './app';
import type { Page } from '@playwright/test';
import { resetTodayShoot, lit, sql } from './staging';

const frame = (page: Page) => page.evaluate(async () => {
  type Sb = { rpc: (f: string) => Promise<{ data: unknown; error: { message: string } | null }> };
  const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc('home_frame');
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>;
});

test('crew smart button shows Check in within 15 minutes of call', async ({ as }) => {
  // The shoot is today with call in 10 minutes and end in 3 hours (Central): that needs the
  // same Central day, so skip from 9 PM (a run at 11:59 PM put the call at 12:09 AM "today").
  const [hh] = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date()).split(':').map(Number);
  test.skip(hh >= 21, 'needs call + 3 hours inside the same Central day');
  const s = await resetTodayShoot();
  // Call in 10 minutes (Central), start 30 minutes after that.
  await sql(`update public.shoots set
      call_time  = to_char((now() at time zone 'America/Chicago') + interval '10 minutes', 'FMHH12:MI AM'),
      start_time = to_char((now() at time zone 'America/Chicago') + interval '40 minutes', 'FMHH12:MI AM'),
      end_time   = to_char((now() at time zone 'America/Chicago') + interval '3 hours', 'FMHH12:MI AM')
    where id = ${lit(s.id)}`);
  try {
    const page = await as('crew1');
    await expect(title(page)).toHaveText('Home');
    await ready(page);
    const smart = page.getByRole('button', { name: 'Check in', exact: true });
    await expect(smart).toBeVisible();
    await smart.click();
    await expect(toast(page)).toContainText('Checked in.');
  } finally {
    await sql(`update public.shoots set call_time = null where id = ${lit(s.id)}`);
    await resetTodayShoot();
  }
});

test('home_frame: owner gets booked $ for the week, crew get none', async ({ as }) => {
  const owner = await as('owner');
  await expect(title(owner)).toHaveText('Home');
  const of = await frame(owner);
  expect(Number(of.booked), 'owner booked (seeded confirmed booking $1,850)').toBeGreaterThanOrEqual(1850);

  const crew = await as('crew1');
  await expect(title(crew)).toHaveText('Home');
  const cf = await frame(crew);
  expect('booked' in cf, 'crew home_frame has booked').toBe(false);
});
