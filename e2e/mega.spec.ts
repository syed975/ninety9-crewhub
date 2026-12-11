// MEGA footage folders (0035). Staging has no MEGA_EMAIL / MEGA_PASSWORD, so the mega-folders
// function only does dry runs there. Owner: "Make folders now" queues the shoot and the run
// marks it Dry run. Crew: the team folder link only for shoots they hold, the client link
// (04 Final) only once Zuhayr turns on "Crew can see the client link".
// Each test makes its own shoots (deleted at the end; shoot_storage goes with them).
import { test, expect, title, toast, ready, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, sql, tag } from './staging';

/** A booked shoot `dayOffset` days out with one shoot part, held by `holder` (or open). Marked posted. */
// With `made`, its folders are saved as made in the same statement, so the 5-minute dry run
// on staging can never claim the shoot in between and overwrite them.
async function makeShoot(name: string, dayOffset: number, holder: string | null, made?: Links): Promise<string> {
  const [{ id }] = await sql<{ id: string }>(`
    with c as (select id from public.clients where name = 'Maple Grove Dental' limit 1),
    s as (insert into public.shoots (client_id, title, kind, day, start_time, end_time, place, status, est_hours, slack_posted_at)
          select c.id, ${lit(name)}, 'Video', ${lit(day(dayOffset))}, '10 AM', '1 PM', '880 Main St, Frisco', 'scheduled', 3, now() from c
          returning id, client_id),
    st as (insert into public.shoot_storage (shoot_id, status, folder_url, final_url, folder_name, made_at)
           select s.id, 'made', ${lit(made?.team ?? null)}, ${lit(made?.final ?? null)}, ${lit(name)}, now() from s where ${made ? 'true' : 'false'})
    insert into public.tickets (shoot_id, client_id, part, kind, title, day, start_time, end_time, place, est_hours, status,
                                person_id, grabbed_at, posted_at, grab_announced_at, reminded_at)
    select s.id, s.client_id, 'shoot', 'Video', ${lit(name)}, ${lit(day(dayOffset))}, '10 AM', '1 PM', '880 Main St, Frisco', 3,
           ${holder ? "'grabbed'" : "'open'"}, ${lit(holder)}, ${holder ? 'now()' : 'null'}, now(), now(), now()
      from s returning shoot_id as id`);
  return id;
}
const dropShoots = (ids: string[]) => sql(`delete from public.tickets where shoot_id = any (${lit(`{${ids.join(',')}}`)}::uuid[]);
  delete from public.shoots where id = any (${lit(`{${ids.join(',')}}`)}::uuid[])`);
const storage = async (id: string) =>
  (await sql<{ status: string; folder_url: string | null; folder_name: string | null }>(
    `select status, folder_url, folder_name from public.shoot_storage where shoot_id = ${lit(id)}`))[0] ?? null;

/** Made-up links, as the function would save them with MEGA set up. */
interface Links { team: string; final: string }
const links = (t: string): Links => ({ team: `https://mega.nz/folder/e2eTeam${t}#k1`, final: `https://mega.nz/folder/e2eFinal${t}#k2` });

const rpc = (page: Page, fn: string, args: Record<string, unknown> = {}) => page.evaluate(async ([f, a]) => {
  type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown; error: { message: string } | null }> };
  const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc(f as string, a as object);
  return { data, error: error?.message ?? null };
}, [fn, args] as const);

async function shootPageOf(page: Page, id: string, name: string | null): Promise<void> {
  await page.goto(`/?tab=shoots&shoot=${id}`);
  if (name) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await ready(page);
}
/** Every link on the page (folds opened), so a hidden link counts too. */
const hrefs = (page: Page) => page.evaluate(() => {
  document.querySelectorAll('details').forEach((d) => { d.open = true; });
  return Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href);
});

test('owner shoot page: Make folders now, then the dry run status (no MEGA secrets on staging)', async ({ as }) => {
  test.setTimeout(150_000); // waits on a real function run (pg_net)
  const name = `E2E mega ${tag()}`;
  const id = await makeShoot(name, 2, account('crew1').personId);
  try {
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await shootPageOf(owner, id, name);
    const sec = owner.locator('#sec-folder');
    await expect(sec.getByRole('heading', { name: 'Footage folder' })).toBeVisible();
    await sec.getByRole('button', { name: 'Make folders now' }).click();
    await expect(toast(owner)).toContainText('Queued. Folders are made within a few minutes.');
    expect((await storage(id))?.folder_url ?? null).toBeNull();

    // mega_queue pokes the function through pg_net (call_crewhub_function, x-cron-secret), the
    // same way the 5-minute sync does. A run takes up to 8 shoots by date, so poke again while
    // ours is still queued.
    const [cfg] = await sql<{ url: boolean; secret: boolean }>(`select exists (select 1 from public.app_config where key = 'functions_url') as url,
      exists (select 1 from vault.decrypted_secrets where name = 'crewhub_cron_secret') as secret`);
    expect(cfg, 'staging can start Edge Functions from the database').toEqual({ url: true, secret: true });
    let polls = 0;
    await expect.poll(async () => {
      const st = (await storage(id))?.status;
      if (st === 'queued' && ++polls % 4 === 0) await sql(`select public.call_crewhub_function('mega-folders')`);
      return st;
    }, { timeout: 75_000, intervals: [2_000] }).toBe('dry-run');
    const s = await storage(id);
    expect(s?.folder_url, 'a dry run makes no link').toBeNull();
    expect(s?.folder_name).toContain(day(2));

    await owner.reload();
    await ready(owner);
    await expect(sec.locator('.mega-status .chip')).toHaveText('Dry run');
    await expect(sec).toContainText('MEGA login is not set up yet, so nothing was made.');
    await expect(sec).toContainText(['Ninety9 Crew', ...s!.folder_name!.split('/')].join(' / ')); // client first (0036)
    await expect(sec).toContainText('No folder yet.');
    await expect(sec.getByRole('link', { name: 'Open in MEGA' })).toHaveCount(0);
  } finally {
    await dropShoots([id]);
  }
});

test('crew get the team folder link only for shoots they are on', async ({ as }) => {
  const t = tag();
  const mineName = `E2E mega mine ${t}`, otherName = `E2E mega other ${t}`;
  const a = links('a' + t), b = links('b' + t);
  const mine = await makeShoot(mineName, 1, account('crew1').personId, a);
  const other = await makeShoot(otherName, 1, account('crew2').personId, b);
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');

    // Through the API.
    expect((await rpc(crew, 'shoot_folder', { shoot: mine })).data).toMatchObject({ folder_url: a.team, final_url: null, lead: false });
    expect((await rpc(crew, 'shoot_folder', { shoot: other })).data, 'folder of a shoot crew1 is not on').toBeNull();
    const home = (await rpc(crew, 'my_footage_folders')).data as Record<string, string>;
    expect(home[mine]).toBe(a.team);
    expect(Object.values(home)).not.toContain(b.team);
    expect((await crew.evaluate(async () => {
      type Sb = { from: (t: string) => { select: (c: string) => Promise<{ data: unknown[] | null }> } };
      return (await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from('shoot_storage').select('*')).data ?? [];
    })).length, 'crew reading shoot_storage directly').toBe(0);

    // On the page.
    await shootPageOf(crew, mine, mineName);
    await expect(crew.locator('#sec-folder').getByRole('link', { name: 'Open in MEGA' })).toHaveAttribute('href', a.team);
    await expect(crew.locator('#sec-folder').getByRole('button', { name: 'Done uploading' })).toBeVisible(); // crew on the shoot (0036)
    await expect(crew.locator('#sec-folder .mega-status')).toHaveCount(0); // status is for Zuhayr and Huzaifa
    await shootPageOf(crew, other, null);
    expect(await hrefs(crew)).not.toContain(b.team);
    await expect(crew.locator('#sec-folder')).toHaveCount(0);

    // crew2 holds the other shoot: they get its link, and none for crew1's.
    const crew2 = await as('crew2');
    await expect(title(crew2)).toHaveText('Home');
    expect(((await rpc(crew2, 'shoot_folder', { shoot: other })).data as { folder_url: string }).folder_url).toBe(b.team);
    expect((await rpc(crew2, 'shoot_folder', { shoot: mine })).data).toBeNull();
  } finally {
    await dropShoots([mine, other]);
  }
});

test('crew see the client link only while Zuhayr has it turned on', async ({ as }) => {
  const t = tag();
  const name = `E2E mega final ${t}`;
  const { team, final } = links('f' + t);
  const id = await makeShoot(name, 1, account('crew1').personId, { team, final });
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await shootPageOf(crew, id, name);
    await expect(crew.locator('#sec-folder').getByRole('link', { name: 'Open in MEGA' })).toHaveAttribute('href', team);
    await expect(crew.locator('#sec-folder')).not.toContainText('Client link');
    expect(await hrefs(crew)).not.toContain(final);
    expect(((await rpc(crew, 'shoot_folder', { shoot: id })).data as { final_url: string | null }).final_url).toBeNull();
    // Crew can't turn it on themselves.
    const refused = await expectConsole(crew, /status of 400/, () => rpc(crew, 'mega_share_final', { shoot: id, on_off: true }));
    expect(refused.error).toContain('OWNER_ONLY');

    // Zuhayr turns it on.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await shootPageOf(owner, id, name);
    const box = owner.locator('#sec-folder').getByRole('checkbox', { name: 'Crew can see the client link' });
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(toast(owner)).toContainText('Crew can see the client link.');
    await ready(owner);
    await expect(box).toBeChecked(); // redrawn from the server

    await crew.reload();
    await ready(crew);
    await expect(crew.locator('#sec-folder')).toContainText('Client link');
    await expect(crew.locator('#sec-folder .mega-final').getByRole('link', { name: 'Open' })).toHaveAttribute('href', final);

    // And off again: gone for the crew.
    await box.uncheck();
    await expect(toast(owner)).toContainText('Client link hidden from crew.');
    await crew.reload();
    await ready(crew);
    await expect(crew.locator('#sec-folder').getByRole('link', { name: 'Open in MEGA' })).toHaveAttribute('href', team);
    await expect(crew.locator('#sec-folder')).not.toContainText('Client link');
    expect(await hrefs(crew)).not.toContain(final);
  } finally {
    await dropShoots([id]);
  }
});
