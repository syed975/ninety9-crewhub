// MEGA footage folders (0035, sorter 0037). The folders are made by the MEGA sorter in GitHub
// Actions (mega-sorter.yml), prod only since F23, so on staging nothing is made. Owner: "Make
// folders now" queues the shoot, which stays Queued, and the last-run line (from mega_runs, or
// "MEGA has not run yet") shows to Zuhayr only. Crew: the team folder and its Raw / Delivery links only for
// shoots and tickets they hold, the client link only once Zuhayr turns on "Crew can see the
// client link".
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
    st as (insert into public.shoot_storage (shoot_id, status, folder_url, final_url, raw_url, delivery_url, folder_name, made_at, layout)
           select s.id, 'made', ${lit(made?.team ?? null)}, ${lit(made?.final ?? null)}, ${lit(made?.raw ?? null)}, ${lit(made?.delivery ?? null)},
                  ${lit(name)}, now(), 2 from s where ${made ? 'true' : 'false'})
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
interface Links { team: string; final: string; raw: string; delivery: string }
const links = (t: string): Links => ({ team: `https://mega.nz/folder/e2eTeam${t}#k1`, final: `https://mega.nz/folder/e2eFinal${t}#k2`,
  raw: `https://mega.nz/folder/e2eRaw${t}#k3`, delivery: `https://mega.nz/folder/e2eDelivery${t}#k4` });

const rpc = (page: Page, fn: string, args: Record<string, unknown> = {}) => page.evaluate(async ([f, a]) => {
  type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown; error: { message: string } | null }> };
  const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc(f as string, a as object);
  return { data, error: error?.message ?? null };
}, [fn, args] as const);

/** How many rows of a table this page's login can read (RLS). */
const rpcRows = (page: Page, table: string) => page.evaluate(async (t) => {
  type Sb = { from: (x: string) => { select: (c: string) => Promise<{ data: unknown[] | null }> } };
  return ((await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from(t).select('*')).data ?? []).length;
}, table);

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

test('owner shoot page: Make folders now queues it; the MEGA last run line is owner only', async ({ as }) => {
  const name = `E2E mega ${tag()}`;
  const id = await makeShoot(name, 2, account('crew1').personId);
  try {
    const [last] = await sql<{ ok: boolean; secs: number }>('select ok, round(coalesce(total_ms, 0) / 1000.0)::int as secs from public.mega_runs order by started_at desc limit 1');
    const runText = last ? `MEGA last run: ${last.ok ? 'ok' : 'failed'}, ${last.secs}s` : 'MEGA has not run yet.';

    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await shootPageOf(owner, id, name);
    const sec = owner.locator('#sec-folder');
    await expect(sec.getByRole('heading', { name: 'Footage folder' })).toBeVisible();
    await expect(sec).toContainText('No folder yet.');
    await expect(sec.locator('.mega-run')).toHaveText(runText);
    await sec.getByRole('button', { name: 'Make folders now' }).click();
    await expect(toast(owner)).toContainText('Queued. Folders are made within a few minutes.');
    const s = await storage(id);
    expect(s?.status).toBe('queued');
    expect(s?.folder_url ?? null, 'nothing made without MEGA').toBeNull();
    await ready(owner);
    await expect(sec.locator('.mega-status .chip')).toHaveText('Queued');
    await expect(sec).toContainText('Folders are made within a few minutes.');
    await expect(sec.locator('.mega-run')).toHaveText(runText);
    await expect(sec.getByRole('link', { name: 'Open in MEGA' })).toHaveCount(0);

    // Partner: the status, but not the run log. Crew on the shoot: neither.
    const partner = await as('partner');
    await expect(title(partner)).toHaveText(/./);
    await shootPageOf(partner, id, name);
    await expect(partner.locator('#sec-folder .mega-status .chip')).toHaveText('Queued');
    await expect(partner.locator('#sec-folder .mega-run')).toHaveCount(0);
    expect((await rpcRows(partner, 'mega_runs')), 'partner reading mega_runs').toBe(0);
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await shootPageOf(crew, id, name);
    await expect(crew.locator('#sec-folder')).toContainText('Folder is being made, check back in a few minutes.');
    await expect(crew.locator('#sec-folder .mega-status')).toHaveCount(0);
    await expect(crew.locator('#sec-folder .mega-run')).toHaveCount(0);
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
    expect(home[mine], 'Upload footage opens Raw (0037)').toBe(a.raw);
    expect(Object.values(home)).not.toContain(b.raw);
    expect(Object.values(home)).not.toContain(b.team);
    // ticket_links (0037): Raw and Delivery for their own ticket only, never the other's.
    const [{ tm, tother: to }] = await sql<{ tm: string; tother: string }>(`select
      (select id from public.tickets where shoot_id = ${lit(mine)} and part = 'shoot') as tm,
      (select id from public.tickets where shoot_id = ${lit(other)} and part = 'shoot') as tother`);
    const tl = (await rpc(crew, 'ticket_links', { ids: [tm, to] })).data as { ticket_id: string; raw_url: string | null; delivery_url: string | null; final_url: string | null }[];
    expect(tl.map((r) => r.ticket_id), 'tickets crew1 gets links for').toEqual([tm]);
    expect(tl[0]).toMatchObject({ raw_url: a.raw, delivery_url: a.delivery, final_url: null });
    expect((await crew.evaluate(async () => {
      type Sb = { from: (t: string) => { select: (c: string) => Promise<{ data: unknown[] | null }> } };
      return (await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from('shoot_storage').select('*')).data ?? [];
    })).length, 'crew reading shoot_storage directly').toBe(0);

    // On the page.
    await shootPageOf(crew, mine, mineName);
    await expect(crew.locator('#sec-folder').getByRole('link', { name: 'Open in MEGA' })).toHaveAttribute('href', a.team);
    await expect(crew.locator('#sec-folder').getByRole('button', { name: 'Done uploading' })).toBeVisible(); // crew on the shoot (0036)
    await expect(crew.locator('#sec-folder').getByRole('link', { name: 'Open Raw' })).toHaveAttribute('href', a.raw);
    await expect(crew.locator('#sec-folder').getByRole('link', { name: 'Open Delivery' })).toHaveAttribute('href', a.delivery);
    await expect(crew.locator('#sec-folder .mega-status')).toHaveCount(0); // status is for Zuhayr and Huzaifa
    await shootPageOf(crew, other, null);
    expect(await hrefs(crew)).not.toContain(b.team);
    await expect(crew.locator('#sec-folder')).toHaveCount(0);

    // crew2 holds the other shoot: they get its link, and none for crew1's.
    const crew2 = await as('crew2');
    await expect(title(crew2)).toHaveText('Home');
    expect(((await rpc(crew2, 'shoot_folder', { shoot: other })).data as { folder_url: string }).folder_url).toBe(b.team);
    expect((await rpc(crew2, 'shoot_folder', { shoot: mine })).data).toBeNull();
    const tl2 = (await rpc(crew2, 'ticket_links', { ids: [tm, to] })).data as { ticket_id: string; raw_url: string | null }[];
    expect(tl2.map((r) => [r.ticket_id, r.raw_url])).toEqual([[to, b.raw]]);
  } finally {
    await dropShoots([mine, other]);
  }
});

test('crew see the client link only while Zuhayr has it turned on', async ({ as }) => {
  const t = tag();
  const name = `E2E mega final ${t}`;
  const { team, final } = links('f' + t);
  const id = await makeShoot(name, 1, account('crew1').personId, links('f' + t));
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
