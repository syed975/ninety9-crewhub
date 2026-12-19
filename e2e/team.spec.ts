// Team directory and Resources (0023), as crew: cards show no phone or email; Resources are
// readable but not editable (no edit controls, and RLS refuses a direct write).
import { test, expect, title, goTab, ready, pageText } from './app';
import { lit, sql } from './staging';

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE = /\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/;

test('crew: Team cards show no phone or email', async ({ as, phone }) => {
  const page = await as('crew1');
  await expect(title(page)).toHaveText('Home');
  await goTab(page, 'Team', phone);
  await expect(page.getByRole('button', { name: /open card$/ }).first()).toBeVisible();
  let text = await pageText(page);
  expect(text.match(EMAIL)?.[0], 'email on Team').toBeUndefined();
  expect(text.match(PHONE)?.[0], 'phone on Team').toBeUndefined();

  // A teammate's card (Crew Two has a phone and email in their profile).
  await page.getByRole('button', { name: 'E2E Crew Two, open card' }).click();
  await expect(title(page)).toHaveText('Team page');
  await ready(page);
  text = await pageText(page);
  expect(text).toContain('e2e crew two');
  expect(text.match(EMAIL)?.[0], "email on a teammate's card").toBeUndefined();
  expect(text.match(PHONE)?.[0], "phone on a teammate's card").toBeUndefined();
  expect(text, "$ on a teammate's card").not.toContain('$');
});

test('crew: Resources are readable, not editable', async ({ as, phone }) => {
  const page = await as('crew1');
  await expect(title(page)).toHaveText('Home');
  await goTab(page, 'Resources', phone);
  await expect(page.getByRole('button', { name: 'Add a resource' })).toHaveCount(0);
  await page.getByRole('button', { name: /Audio checklist/ }).click();
  await expect(page.locator('#main')).toContainText('Fresh batteries');
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.locator('#main textarea')).toHaveCount(0);

  // Straight to the API with the crew login: RLS changes nothing.
  const [{ id, before }] = await sql<{ id: string; before: string }>(
    `select id, title as before from public.resources where title = 'Audio checklist' limit 1`);
  const res = await page.evaluate(async (rid) => {
    type Sb = { from: (t: string) => { update: (v: object) => { eq: (c: string, v: string) => { select: () => Promise<{ data: unknown[] | null; error: { message: string } | null }> } } } };
    const sb = (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase;
    const { data, error } = await sb.from('resources').update({ title: 'Changed by crew' }).eq('id', rid).select();
    return { rows: data?.length ?? 0, error: error?.message ?? null };
  }, id);
  expect(res.rows).toBe(0);
  const [after] = await sql<{ title: string }>(`select title from public.resources where id = ${lit(id)}`);
  expect(after.title).toBe(before);
});
