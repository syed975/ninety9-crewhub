// Connect MEGA (0043, onboarding rows 0049): crew enter their MEGA email on Me; Zuhayr's Home
// shows "Share Ninety9 Crew with <name> (<email>)" under Remote → Sales → Onboarding (F72: not on Home); he taps Shared;
// crew see the accept steps and tap Done → accepted. Crew one never sees crew two's MEGA email.
// Uses E2E Crew Two and puts their mega_access row back afterwards.
import { test, expect, title, toast, ready, goTab, rowWith } from './app';
import type { Page } from '@playwright/test';
import { account, lit, sql, tag } from './staging';

const state = async (pid: string) =>
  (await sql<{ status: string; email: string | null }>(`select status, email from public.mega_access where person_id = ${lit(pid)}`))[0] ?? null;

async function megaOnMe(page: Page, phone: boolean) {
  await goTab(page, 'Me', phone);
  await expect(page.locator('#sec-mega')).toBeVisible();
}

test('crew MEGA step: email → owner Shared → accept steps → Done; crew one never sees the email', async ({ as, phone }) => {
  const me = account('crew2').personId!;
  const email = `e2e-mega-${tag()}@example.test`;
  const [before] = await sql<{ row: string | null }>(`select to_jsonb(m) - 'person_id' as row from public.mega_access m where person_id = ${lit(me)}`);
  await sql(`delete from public.mega_access where person_id = ${lit(me)}`);
  try {
    // Crew two: Me → MEGA → enter the email.
    const crew = await as('crew2');
    await expect(title(crew)).toHaveText('Home');
    await megaOnMe(crew, phone);
    await expect(crew.locator('#sec-mega .mega-chip')).toHaveText('Not set up');
    await crew.locator('#sec-mega').getByLabel('MEGA account email').fill(email);
    await crew.locator('#sec-mega').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(crew)).toContainText('Saved. Zuhayr shares the folder with that email.');
    expect(await state(me)).toEqual({ status: 'email_given', email });
    await ready(crew);
    await expect(crew.locator('#sec-mega .mega-chip')).toHaveText('Waiting for Zuhayr');

    // Crew one: no way to read crew two's MEGA email (table, RPC, or Home).
    const other = await as('crew1');
    await expect(title(other)).toHaveText('Home');
    await ready(other);
    const peek = await other.evaluate(async (pid) => {
      type Sb = { from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => Promise<{ data: unknown[] | null }> } };
        rpc: (f: string) => Promise<{ data: unknown }> };
      const sb = (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase;
      return { rows: ((await sb.from('mega_access').select('email').eq('person_id', pid)).data ?? []).length, mine: JSON.stringify((await sb.rpc('mega_me')).data) };
    }, me);
    expect(peek.rows, "crew one reading crew two's mega_access").toBe(0);
    expect(peek.mine).not.toContain(email);
    await expect(other.locator('#main')).not.toContainText(email);

    // Owner: Remote → Sales → Onboarding → Shared (F72: Home asks only the focus list).
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await ready(owner);
    await expect(owner.locator('#sec-onboarding-asks')).toHaveCount(0);
    await goTab(owner, 'Remote', phone);
    const group = owner.locator('#ck-onboarding');
    await expect(group).toBeVisible();
    const row = rowWith(group, `Share Ninety9 Crew with E2E Crew Two (${email})`, 'Shared');
    await row.getByRole('button', { name: 'Shared', exact: true }).click();
    await expect(toast(owner)).toContainText('Shared. E2E gets a message to accept it.');
    await expect.poll(async () => (await state(me))?.status, { timeout: 20_000 }).toBe('shared');

    // Crew two: the accept steps, then Done.
    await crew.reload();
    await ready(crew);
    await megaOnMe(crew, phone);
    await expect(crew.locator('#sec-mega .mega-chip')).toHaveText('Accept it');
    await expect(crew.locator('#sec-mega')).toContainText(`Open MEGA and sign in with ${email}.`);
    await expect(crew.locator('#sec-mega')).toContainText('Go to Shared items → Incoming. Ninety9 Crew is there.');
    await crew.locator('#sec-mega').getByRole('button', { name: 'Done', exact: true }).click();
    await expect(toast(crew)).toContainText('Done. Job links open the right folder now.');
    expect((await state(me))?.status).toBe('accepted');
    await ready(crew);
    await expect(crew.locator('#sec-mega .mega-chip')).toHaveText('Done');
  } finally {
    await sql(`delete from public.notifications where person_id = ${lit(me)} and kind = 'mega';
      delete from public.mega_access where person_id = ${lit(me)};
      ${before?.row ? `insert into public.mega_access select (jsonb_populate_record(null::public.mega_access, ${lit(JSON.stringify(before.row))}::jsonb || jsonb_build_object('person_id', ${lit(me)}))).*;` : ''}`);
  }
});
