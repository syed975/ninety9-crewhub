// Jobs after F18 (0036) and the folder sorter (0037): To edit shows Open Raw / Open Delivery,
// Delivered moves the edit to In review with the Delivery link and tells Zuhayr (Send another
// link instead starts from that link too); Done uploading changes the chip and moves Home's button to Log hours;
// All tickets keeps its sort through a reload and shows Move to client only on _Inbox folders,
// only to Zuhayr; crew never see tickets of Tentative shoots, and private clients only as
// "Private clients". Each test makes its own rows and removes them.
import { test, expect, title, toast, ready, goTab, pageText, fold, expectConsole, answer } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, resetTodayShoot, sql, tag } from './staging';

const mega = (t: string, sub: string) => `https://mega.nz/folder/e2e${sub}${t}#k`;
const CLIENT = 'Maple Grove Dental';

async function jobsSeg(page: Page, phone: boolean, seg: RegExp): Promise<void> {
  await goTab(page, 'Jobs', phone);
  await page.getByRole('tablist', { name: 'Jobs' }).getByRole('tab', { name: seg }).click();
  await ready(page);
}

/** An edit-only ticket (no shoot) with a made job folder. holder: grabbed by them, else open.
 *  folderClient: the client folder it sits in ('_Inbox' for none). One statement, so the
 *  5-minute MEGA dry run can never claim it in between. Returns the ticket id. */
async function editJob(name: string, holder: string | null, folderClient: string, withClient: boolean, t: string): Promise<string> {
  const [{ id }] = await sql<{ id: string }>(`
    with tk as (insert into public.tickets (part, kind, title, due, est_hours, status, person_id, grabbed_at, client_id,
                                            posted_at, grab_announced_at, reminded_at)
                values ('edit', 'Editing', ${lit(name + ' – edit')}, ${lit(day(3))}, 2, ${holder ? "'grabbed'" : "'open'"}, ${lit(holder)},
                        ${holder ? 'now()' : 'null'}, ${withClient ? `(select id from public.clients where name = ${lit(CLIENT)} limit 1)` : 'null'},
                        now(), now(), now())
                returning id),
    js as (insert into public.job_storage (ticket_id, status, folder_handle, folder_url, edits_url, final_url, raw_url, delivery_url,
                                           folder_name, made_at, layout)
           select id, 'made', ${lit('h' + t)}, ${lit(mega(t, 'Job'))}, ${lit(mega(t, 'Edits'))}, ${lit(mega(t, 'Final'))},
                  ${lit(mega(t, 'Raw'))}, ${lit(mega(t, 'Delivery'))}, ${lit(`${folderClient}/${day(3)} ${name} - Edit`)}, now(), 2 from tk)
    select id from tk`);
  return id;
}
const dropTickets = (ids: string[]) => sql(`delete from public.edits where ticket_id = any (${lit(`{${ids.join(',')}}`)}::uuid[]);
  delete from public.tickets where id = any (${lit(`{${ids.join(',')}}`)}::uuid[])`);

test('To edit: Raw and Delivery links; Delivered moves the edit to In review and tells Zuhayr', async ({ as, phone }) => {
  const t = tag(), name = `E2E cut ${t}`, me = account('crew1').personId!;
  const ticket = await editJob(name, me, CLIENT, true, t);
  await sql(`insert into public.edits (ticket_id, person_id, project, client_name, due, status)
             values (${lit(ticket)}, ${lit(me)}, ${lit(name)}, ${lit(CLIENT)}, ${lit(day(3))}, 'Not started')`);
  try {
    // Crew B can't deliver someone else's ticket.
    const crew2 = await as('crew2');
    await expect(title(crew2)).toHaveText('Home');
    const other = await expectConsole(crew2, /status of 400/, () => crew2.evaluate(async (id) => {
      type Sb = { rpc: (f: string, a: object) => Promise<{ error: { message: string } | null }> };
      return (await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc('mark_delivered', { ticket: id })).error?.message ?? null;
    }, ticket));
    expect(other).toContain('NOT_YOURS');

    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await jobsSeg(crew, phone, /^To edit/);
    const card = crew.locator(`#job-${ticket}`);
    await expect(card.getByRole('link', { name: 'Open Raw' })).toHaveAttribute('href', mega(t, 'Raw'));
    await expect(card.getByRole('link', { name: 'Open Delivery' })).toHaveAttribute('href', mega(t, 'Delivery'));
    await expect(card).toContainText('Open Delivery.'); // steps for the Delivery folder (F22)
    await expect(card).toContainText('Wait until MEGA shows 100%, then tap Delivered.');
    await fold(card, 'Send another link instead').click();
    await expect(card.getByLabel('Review link')).toHaveValue(mega(t, 'Delivery'));
    await card.getByRole('button', { name: 'Delivered', exact: true }).click();
    await answer(crew, 'Yes, delivered'); // asks once (F22)
    await expect(toast(crew)).toContainText('Marked delivered. Zuhayr gets the link.');
    const state = async () => (await sql<{ status: string; review_link: string; delivered: boolean; told: boolean }>(`
      select e.status, e.review_link, t.delivered_at is not null as delivered,
             exists (select 1 from public.notifications n where n.person_id = ${lit(account('owner').personId)} and n.kind = 'delivered'
                      and n.ref like ${lit('delivered:' + ticket + '%')} and n.body like ${lit('%' + mega(t, 'Delivery') + '%')}) as told
        from public.edits e join public.tickets t on t.id = e.ticket_id where e.ticket_id = ${lit(ticket)}`))[0];
    await expect.poll(state, { timeout: 20_000 }).toEqual({ status: 'In review', review_link: mega(t, 'Delivery'), delivered: true, told: true });
    await expect(crew.locator(`#job-${ticket}`)).toContainText('v1 sent. Waiting on Zuhayr or Huzaifa.');
    await expect(crew.locator(`#job-${ticket}`).getByRole('button', { name: 'Delivered', exact: true })).toHaveCount(0);

    // Zuhayr sees it in his Inbox.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Inbox', phone);
    await expect(owner.getByRole('button').filter({ hasText: `Delivered: ${name}` }).first()).toBeVisible();
  } finally {
    await sql(`delete from public.notifications where ref like ${lit('delivered:' + ticket + '%')}`);
    await dropTickets([ticket]);
  }
});

test('Done uploading: the chip changes and Home moves on to Log hours', async ({ as, phone }) => {
  // The shoot is today with its call 3 hours ago (Central), so it has to be 3 AM or later there.
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  test.skip(hour < 3, 'needs a call time 3 hours back on the same Central day');
  const me = account('crew1').personId!;
  const s = await resetTodayShoot();
  const t = tag();
  await sql(`
    update public.shoots set
      call_time  = to_char((now() at time zone 'America/Chicago') - interval '3 hours', 'FMHH12:MI AM'),
      start_time = to_char((now() at time zone 'America/Chicago') - interval '3 hours', 'FMHH12:MI AM'),
      end_time   = to_char((now() at time zone 'America/Chicago') - interval '1 hour', 'FMHH12:MI AM')
     where id = ${lit(s.id)};
    update public.tickets set est_hours = 2 where shoot_id = ${lit(s.id)} and part = 'shoot' and person_id = ${lit(me)};
    insert into public.shoot_storage (shoot_id, status, folder_url, final_url, folder_name, made_at)
    values (${lit(s.id)}, 'made', ${lit(mega(t, 'Shoot'))}, ${lit(mega(t, 'Final'))}, 'E2E', now())
    on conflict (shoot_id) do update set status = 'made', folder_url = excluded.folder_url, final_url = excluded.final_url, final_shared = false`);
  const [{ ticket, logged }] = await sql<{ ticket: string; logged: boolean }>(`
    select t.id as ticket, exists (select 1 from public.hours h where h.person_id = ${lit(me)} and h.date = public.central_today()) as logged
      from public.tickets t where t.shoot_id = ${lit(s.id)} and t.part = 'shoot' and t.person_id = ${lit(me)}`);
  expect(logged, 'crew1 has no hours today (seed), so Home can ask for them').toBe(false);
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await ready(crew);
    await expect(crew.locator('.smart-btn')).toHaveText('Upload footage');

    await jobsSeg(crew, phone, /^To shoot/);
    const card = crew.locator(`#job-${ticket}`);
    await expect(card.getByRole('link', { name: 'Open Raw' })).toHaveAttribute('href', mega(t, 'Shoot')); // no Raw yet: the job folder
    await expect(card).toContainText('Wait until MEGA shows 100%, then tap Done uploading.');
    await card.getByRole('button', { name: 'Done uploading' }).click();
    await expect(toast(crew)).toContainText('Upload marked done. Zuhayr is told.');
    await expect(card.locator('.up-row').getByText('Uploaded', { exact: true })).toBeVisible(); // at once
    await expect.poll(async () => (await sql<{ up: boolean }>(`select uploaded_at is not null as up from public.tickets where id = ${lit(ticket)}`))[0].up,
      { timeout: 20_000 }).toBe(true);
    await expect(crew.locator(`#job-${ticket} .up-row .chip.ok`)).toHaveText(/^Uploaded .+/); // with the time, after the redraw
    await expect(crew.locator(`#job-${ticket}`).getByRole('button', { name: 'Done uploading' })).toHaveCount(0);

    await goTab(crew, 'Home', phone);
    await expect(crew.locator('.smart-btn')).toHaveText('Log hours');
  } finally {
    await sql(`delete from public.notifications where ref = ${lit('upload:' + ticket)};
               delete from public.shoot_storage where shoot_id = ${lit(s.id)};
               update public.shoots set call_time = null where id = ${lit(s.id)}`);
    await resetTodayShoot();
  }
});

test('All tickets: the sort survives a reload; Move to client only on _Inbox folders, only for Zuhayr', async ({ as, phone }) => {
  const t = tag(), inbox = `E2E inbox ${t}`, filed = `E2E filed ${t}`;
  const a = await editJob(inbox, null, '_Inbox', false, 'i' + t);
  const b = await editJob(filed, null, CLIENT, true, 'f' + t);
  const rowOf = (page: Page, name: string) => page.locator('#sec-all .job').filter({ hasText: `${name} – edit` });
  try {
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await jobsSeg(owner, phone, /^All tickets/);
    const sort = owner.getByLabel('Sort by');
    await expect(sort).toHaveValue('client'); // the default
    await sort.selectOption('person');
    await expect(owner.locator('#sec-all h4.client-h').filter({ hasText: /^Open$/ }).first()).toBeVisible(); // grouped by person
    await owner.reload();
    await ready(owner);
    await owner.getByRole('tablist', { name: 'Jobs' }).getByRole('tab', { name: /^All tickets/ }).click();
    await ready(owner);
    await expect(owner.getByLabel('Sort by')).toHaveValue('person');
    await expect(owner.locator('#sec-all h4.client-h').filter({ hasText: /^Open$/ }).first()).toBeVisible();

    // _Inbox folder: Move to client. A client's folder: none.
    await expect(rowOf(owner, inbox)).toContainText('Ninety9 Crew / _Inbox /');
    await expect(rowOf(owner, inbox).getByText('In _Inbox')).toBeVisible();
    await expect(rowOf(owner, filed)).toContainText(`Ninety9 Crew / ${CLIENT} /`);
    await expect(rowOf(owner, filed).getByLabel('Client', { exact: true })).toHaveCount(0);
    await expect(rowOf(owner, filed).getByRole('button', { name: 'Move' })).toHaveCount(0);
    await rowOf(owner, inbox).getByLabel('Client', { exact: true }).selectOption(CLIENT);
    await rowOf(owner, inbox).getByRole('button', { name: 'Move' }).click();
    await expect(toast(owner)).toContainText(`Moving to ${CLIENT}. The links stay the same.`);
    const [js] = await sql<{ move_to: string }>(`select move_to from public.job_storage where ticket_id = ${lit(a)}`);
    expect(js.move_to).toBe(CLIENT); // waits for a MEGA login (staging has none)

    // Partner: same list, the path, but no Move to client.
    const partner = await as('partner');
    await expect(title(partner)).toHaveText(/./);
    await jobsSeg(partner, phone, /^All tickets/);
    await expect(rowOf(partner, inbox)).toContainText('Ninety9 Crew / _Inbox /');
    await expect(rowOf(partner, inbox).getByLabel('Client', { exact: true })).toHaveCount(0);
    await expect(rowOf(partner, inbox).getByRole('button', { name: 'Move' })).toHaveCount(0);
  } finally {
    await dropTickets([a, b]);
  }
});

test('crew never see Tentative-shoot tickets in Open jobs; private clients show as "Private clients"', async ({ as, phone }) => {
  const t = tag();
  const tentative = `E2E tentative ${t}`;
  const priv = `Rivera family – E2E portraits ${t} (Thumbtack)`;
  const mk = (title: string, client: string, status: string, d: number) => `
    with s as (insert into public.shoots (client_id, title, kind, day, start_time, end_time, place, status, est_hours, slack_posted_at)
               select id, ${lit(title)}, 'Photo', ${lit(day(d))}, '10 AM', '12 PM', '880 Main St, Frisco', ${lit(status)}, 2, now()
                 from public.clients where name = ${lit(client)} limit 1 returning id, client_id)
    insert into public.tickets (shoot_id, client_id, part, kind, title, day, start_time, end_time, place, est_hours, status,
                                posted_at, grab_announced_at, reminded_at)
    select id, client_id, 'shoot', 'Photo', ${lit(title)}, ${lit(day(d))}, '10 AM', '12 PM', '880 Main St, Frisco', 2, 'open', now(), now(), now()
      from s returning shoot_id`;
  const [{ shoot_id: s1 }] = await sql<{ shoot_id: string }>(mk(tentative, CLIENT, 'tentative', 6));
  const [{ shoot_id: s2 }] = await sql<{ shoot_id: string }>(mk(priv, 'Rivera family', 'scheduled', 7));
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await jobsSeg(crew, phone, /^To shoot/);
    const text = await pageText(crew);
    expect(text, 'tentative shoot ticket in crew Open jobs').not.toContain(tentative.toLowerCase());
    expect(text, 'private client name for crew').not.toContain('rivera');
    // F27: Open jobs go by date; the card names the client, "Private clients" for private ones.
    const card = crew.locator('#sec-shoot .job').filter({ hasText: `E2E portraits ${t}` }); // the public title
    await expect(card).toHaveCount(1);
    await expect(card.locator('.oj-facts li').filter({ hasText: /^Private clients$/ })).toHaveCount(1);
    const seen = await crew.evaluate(async (ids) => {
      type Sb = { from: (x: string) => { select: (c: string) => { in: (c: string, v: string[]) => Promise<{ data: { shoot_id: string }[] | null }> } } };
      return ((await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from('tickets').select('shoot_id').in('shoot_id', ids)).data ?? []).map((r) => r.shoot_id);
    }, [s1, s2]);
    expect(seen, 'tickets crew can read').toEqual([s2]);

    // Zuhayr sees both, with the real names.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await jobsSeg(owner, phone, /^All tickets/);
    await expect(owner.locator('#sec-all')).toContainText(tentative);
    await expect(owner.locator('#sec-all')).toContainText(priv);
  } finally {
    await sql(`delete from public.tickets where shoot_id in (${lit(s1)}, ${lit(s2)});
               delete from public.shoots where id in (${lit(s1)}, ${lit(s2)})`);
  }
});
