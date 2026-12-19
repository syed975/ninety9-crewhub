// Availability (F27, 0044): crew fill the next 14 days with a preset ("Weekdays after 5 PM,
// weekends"); nothing is saved until Save; Save writes exactly the preset. Uses E2E Crew Two
// (other specs rely on Crew One's seeded availability) and puts their rows back afterwards.
import { test, expect, title, toast, goTab } from './app';
import { account, day, lit, sql } from './staging';

const EVENINGS = [17, 18, 19, 20, 21, 22];
const ALL = Array.from({ length: 15 }, (_, i) => i + 8);
const weekend = (ymd: string) => [0, 6].includes(new Date(ymd + 'T12:00:00Z').getUTCDay());
const freeHours = (slots: Record<string, string>) => Object.entries(slots).filter(([, v]) => v === 'free').map(([k]) => Number(k)).sort((a, b) => a - b);

test('crew fill availability with a preset; nothing is saved until Save; Save keeps it', async ({ as, phone }) => {
  const me = account('crew2').personId!;
  const from = day(0), to = day(13);
  const rows = () => sql<{ day: string; slots: Record<string, string>; mode: string }>(
    `select day::text as day, slots, mode from public.availability where person_id = ${lit(me)} and day between ${lit(from)} and ${lit(to)} order by day`);
  const before = await rows();
  // Start from empty days so every one of the 14 is a change.
  await sql(`delete from public.availability where person_id = ${lit(me)} and day between ${lit(from)} and ${lit(to)}`);
  try {
    const crew = await as('crew2');
    await expect(title(crew)).toHaveText('Home');
    await goTab(crew, 'Availability', phone);
    await crew.getByRole('button', { name: 'Weekdays after 5 PM, weekends' }).click();
    await expect(toast(crew)).toContainText('Filled in. Check it, then Save.');
    await expect(crew.locator('.av2-status')).toHaveText('Not saved yet. Nobody sees changes until you tap Save.');
    expect(await rows(), 'saved before Save').toEqual([]);

    await crew.getByRole('button', { name: 'Save 14 days' }).click();
    await expect(toast(crew)).toContainText('Saved 14 days.');
    const saved = await rows();
    expect(saved.map((r) => r.day)).toEqual(Array.from({ length: 14 }, (_, i) => day(i)));
    for (const r of saved) {
      expect(freeHours(r.slots), `free hours on ${r.day}`).toEqual(weekend(r.day) ? ALL : EVENINGS);
      expect(r.mode).toBe('shoot');
    }
    await expect(crew.locator('.av2-status')).toHaveText(/^Saved \S+ \S+\. Next week: free 7 of 7 days\.$/);
    await expect(crew.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  } finally {
    await sql(`delete from public.availability where person_id = ${lit(me)} and day between ${lit(from)} and ${lit(to)};
      ${before.map((r) => `insert into public.availability (person_id, day, slots, mode) values (${lit(me)}, ${lit(r.day)}, ${lit(JSON.stringify(r.slots))}::jsonb, ${lit(r.mode)});`).join('\n')}`);
  }
});
