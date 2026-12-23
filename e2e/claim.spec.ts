// New login → "Who are you?" → picks a name → owner approves on Crew hub → setup → Hub.
// Uses its own login and its own crew name each run, and removes both at the end.
import { test, expect, title, goTab, toast, ready, answer } from './app';
import { deleteLogin, lit, newLogin, sql, tag } from './staging';

test('unlinked login only sees "Who are you?"', async ({ as }) => {
  const page = await as('unlinked');
  await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
  await expect(page.locator('nav')).toHaveCount(0);
  expect(await page.locator('body').innerText()).not.toContain('$');
});

test('claim flow: pick a name, owner approves, setup, lands on Hub', async ({ as, phone }) => {
  const t = tag();
  const name = `E2E Claim ${t}`;
  const [{ id: personId }] = await sql<{ id: string }>(
    `insert into public.people (name, role, active) values (${lit(name)}, 'crew', true) returning id`);
  const creds = await newLogin(`e2e-claim-${t}@example.test`);
  try {
    // Claimant picks the name (confirm() is accepted by the fixture).
    const me = await as(creds);
    await expect(me.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
    await me.getByRole('button', { name, exact: true }).click();
    await answer(me, `Yes, I'm ${name.split(' ')[0]}`); // asks once (F24: was confirm())
    await expect(me.getByRole('heading', { name: 'Waiting for Zuhayr to approve' })).toBeVisible();

    // Owner approves it on Crew hub → Approvals.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Crew hub', phone);
    await owner.locator('#sec-approvals .row', { hasText: name }).getByRole('button', { name: 'Approve' }).click();
    await expect(toast(owner)).toContainText(`${name} approved`);

    // Claimant: the page redraws on its own (Realtime); "Check again" if it hasn't yet.
    const step = me.locator('section.card .brand', { hasText: /Setup · step 1 of/ });
    await step.waitFor({ timeout: 8_000 }).catch(async () => { await me.getByRole('button', { name: 'Check again' }).click(); });
    await expect(step).toBeVisible();

    // Setup: contact → what you do → (Slack, if an invite link is set) → crew rules.
    for (let i = 0; i < 5; i++) {
      const head = (await me.locator('section.card h2').first().textContent())!.trim();
      if (head === 'Your contact info') {
        await me.getByLabel('Your name', { exact: true }).fill(name);
        await me.getByLabel('Phone', { exact: true }).fill('214-555-0123');
        await me.getByLabel('Email', { exact: true }).fill(creds.email);
        await me.getByLabel('Emergency contact name').fill('Test Contact');
        await me.getByLabel('Emergency contact phone').fill('214-555-0199');
      } else if (head === 'What you do') {
        await me.getByRole('button', { name: 'Photo', exact: true }).click();
        await me.getByRole('button', { name: 'M', exact: true }).click();
      } else if (head === 'Join Slack') {
        await me.getByLabel('I joined the Ninety9 Slack').check();
      } else if (head === 'Crew rules') {
        for (const box of await me.locator('section.card input[type=checkbox]').all()) await box.check();
      }
      const next = me.getByRole('button', { name: /^(Next|Finish)$/ });
      const label = await next.textContent();
      await next.click();
      if (label === 'Finish') break;
      await expect(me.locator('section.card h2').first()).not.toHaveText(head);
    }
    await expect(title(me)).toHaveText('Home');
    await ready(me);

    const [row] = await sql<{ linked: boolean; setup_done: boolean }>(
      `select auth_user_id = ${lit(creds.userId)} as linked, setup_done from public.people where id = ${lit(personId)}`);
    expect(row).toEqual({ linked: true, setup_done: true });
  } finally {
    await sql(`delete from public.people where id = ${lit(personId)}`); // claims, profile and rate go with it
    await deleteLogin(creds.userId);
  }
});
