// Tickets (0074): Zuhayr's one place to make, edit, assign and remove tickets. New ticket, the
// To-ticket inbox (Make ticket, Dismiss), Assign / Unassign, Remove with both Undos, and an edit that
// must not touch what it doesn't show. Huzaifa reads only; crew have no Tickets screen at all.
//
// Slack stays quiet: every ticket here starts with crew on it, or is marked as already posted and
// announced. Repost is not tapped, because it clears that mark on purpose.
import { test, expect, title, toast, ready, undo, noOverflow, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, sql, tag } from './staging';

const open = async (page: Page) => {
  await expect(title(page)).toHaveText('Home');
  await page.goto('/?tab=tickets');
  await expect(title(page)).toHaveText('Tickets');
  await ready(page);
};
const tab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: new RegExp(`^${name}( \\d+)?$`) });
const card = (page: Page, text: string) => page.locator('.tm-row', { hasText: text });
/** A button on a ticket row, by its exact name ("Assign" is not "Unassign"). */
const tap = (page: Page, text: string, button: string) => card(page, text).getByRole('button', { name: button, exact: true }).click();

const quiet = (t: string) => sql(`update public.tickets set posted_at = now(), grab_announced_at = now(), reminded_at = now() where title like ${lit(t + '%')}`);
const shootPart = async (t: string) => (await sql<{ id: string; status: string; person_id: string | null; place: string | null; shoot_status: string }>(`
  select k.id, k.status, k.person_id, k.place, s.status as shoot_status
    from public.tickets k join public.shoots s on s.id = k.shoot_id where k.title = ${lit(t)} and k.part = 'shoot'`))[0];

/** Everything a test made, by its title (shoot_writes go with the shoot). */
const clean = (t: string, client: string) => sql(`
  delete from public.ticket_removals r using public.tickets k where k.title like ${lit(t + '%')} and k.id = any (r.ticket_ids);
  delete from public.booking_proposals where client = ${lit(client)};
  delete from public.notifications where body like ${lit('%' + t + '%')};
  delete from public.edits where project like ${lit(t + '%')};
  delete from public.tickets where title like ${lit(t + '%')};
  delete from public.shoots where title = ${lit(t)};
  delete from public.clients where name = ${lit(client)}`);

test('owner makes a ticket, unassigns, reassigns, removes it and brings it back', async ({ as, phone }) => {
  const id = tag(), job = `E2E job ${id}`, client = `E2E client ${id}`;
  const one = account('crew1').personId!, two = account('crew2').personId!;
  try {
    const page = await as('owner');
    await open(page);
    await noOverflow(page, phone, 'Tickets');

    // New ticket: a date is needed; Headshots has no edit part. Crew One goes straight on it.
    await page.getByRole('button', { name: 'New ticket' }).click();
    const sheet = page.getByRole('dialog', { name: 'New ticket' });
    await sheet.getByLabel('Type').selectOption('Headshots');
    await sheet.getByLabel('Client', { exact: true }).fill(client);
    await sheet.getByLabel('Title', { exact: true }).fill(job);
    await sheet.getByRole('button', { name: 'Create' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Pick a date.');
    await sheet.getByLabel('Date').fill(day(40));
    await sheet.getByLabel('Start').fill('14:00');
    await sheet.getByLabel('Place').fill('880 Main St, Frisco');
    // The list is drawn again when the date changes (who is free that day).
    await expect(sheet.getByRole('checkbox', { name: /E2E Crew One/ })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await sheet.getByRole('checkbox', { name: /E2E Crew One/ }).check();
    await sheet.getByRole('button', { name: 'Create' }).click();
    await expect(sheet).toBeHidden();
    await quiet(job);
    await ready(page);
    expect(await shootPart(job)).toMatchObject({ status: 'grabbed', person_id: one, place: '880 Main St, Frisco', shoot_status: 'scheduled' });

    // Unassign: back to open. Assign: Crew Two.
    await tab(page, 'Taken').click();
    await expect(card(page, client)).toContainText('2 PM');
    await tap(page, client, 'Unassign');
    await page.getByRole('dialog').getByRole('button', { name: 'Unassign', exact: true }).click();
    await expect.poll(async () => (await shootPart(job)).person_id).toBeNull();
    await ready(page);
    await tab(page, 'Open').click();
    await expect(card(page, client)).toContainText('Nobody');
    await tap(page, client, 'Assign');
    const pick = page.getByRole('dialog', { name: `Who takes ${client}?` });
    await pick.locator('.gt-person', { hasText: 'E2E Crew Two' }).click();
    await expect(pick).toBeHidden();
    await expect.poll(async () => (await shootPart(job)).person_id).toBe(two);
    await ready(page);
    await quiet(job);

    // Remove, then the 5-second Undo: nothing is sent.
    await tab(page, 'Taken').click();
    const removing = async (why: string) => {
      await tap(page, client, 'Remove');
      const ask = page.getByRole('dialog', { name: `Remove ${client}?` });
      await ask.getByLabel('Reason (optional)').fill(why);
      await ask.getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(toast(page)).toContainText(`Removed ${client}.`);
      await expect(card(page, client)).toBeHidden();
    };
    await removing('Tapped by mistake');
    await undo(page).click();
    await expect(card(page, client)).toBeVisible();
    await page.waitForTimeout(7_000); // past the Undo window
    expect((await shootPart(job)).status, 'removed despite Undo').toBe('grabbed');

    // Remove for real: cancelled with its shoot, never deleted. Undo under Cancelled puts both back.
    await removing('Client cancelled');
    await expect.poll(async () => (await shootPart(job)).status, { timeout: 20_000 }).toBe('cancelled');
    expect((await shootPart(job)).shoot_status).toBe('cancelled');
    await ready(page);
    await tab(page, 'Cancelled').click();
    await expect(card(page, client)).toContainText('Client cancelled');
    await tap(page, client, 'Undo');
    await expect.poll(() => shootPart(job)).toMatchObject({ status: 'grabbed', person_id: two, shoot_status: 'scheduled' });
  } finally {
    await clean(job, client);
  }
});

test("editing a shoot keeps the editor's due date and the job's own Type", async ({ as }) => {
  const id = tag(), job = `E2E job ${id}`, client = `E2E client ${id}`;
  try {
    // A taken shoot with an open edit part due later, and a Type that isn't one of the sheet's own.
    await sql(`
      with c as (insert into public.clients (name) values (${lit(client)}) returning id),
      s as (insert into public.shoots (client_id, title, kind, day, start_time, end_time, place, est_hours, status, notion_crew)
            select id, ${lit(job)}, 'Wedding video', ${lit(day(41))}, '10 AM', '1 PM', 'Old place', 3, 'scheduled', '{E2E}' from c returning id, client_id),
      g as (select gen_random_uuid() as id)
      insert into public.tickets (group_id, shoot_id, client_id, part, kind, title, day, due, start_time, end_time, place, est_hours, status, person_id,
                                  posted_at, grab_announced_at, reminded_at)
      select g.id, s.id, s.client_id, x.part, x.kind, x.title, ${lit(day(41))}::date, x.due::date, '10 AM', '1 PM', 'Old place', 3, x.status, x.person::uuid, now(), now(), now()
        from s, g, (values ('shoot', 'Wedding video', ${lit(job)}, null, 'grabbed', ${lit(account('crew1').personId)}),
                           ('edit', 'Wedding video editing', ${lit(job + ' – edit')}, ${lit(day(48))}, 'open', null)) as x (part, kind, title, due, status, person)`);
    const page = await as('owner');
    await open(page);
    await tab(page, 'Taken').click();
    await tap(page, client, 'Edit');
    const sheet = page.getByRole('dialog', { name: `Edit ${client}` });
    await expect(sheet.getByLabel('Type')).toHaveValue('Wedding video');
    await expect(sheet.getByLabel('Editor due')).toHaveValue(day(48));
    await sheet.getByLabel('Place').fill('New place');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toBeHidden();
    const rows = await sql(`select part, kind, place, due::text as due from public.tickets where title like ${lit(job + '%')} order by part`);
    expect(rows).toEqual([
      { part: 'edit', kind: 'Wedding video editing', place: 'New place', due: day(48) },
      { part: 'shoot', kind: 'Wedding video', place: 'New place', due: null },
    ]);
  } finally {
    await clean(job, client);
  }
});

test('To ticket: Make ticket and Dismiss clear the inbox', async ({ as }) => {
  const id = tag(), client = `E2E client ${id}`, job = `${client} – headshots`;
  try {
    await sql(`insert into public.booking_proposals (source, source_id, client, day, start_time, place, kind, who, quote, person_id) values
      ('Messages', ${lit('e2e:' + id + '-1')}, ${lit(client)}, ${lit(day(42))}, '3 PM', '1200 Lake Dr, Richardson', 'Headshots', 'Pat', 'Can you do the 3 PM?', ${lit(account('crew1').personId)}),
      ('Messages', ${lit('e2e:' + id + '-2')}, ${lit(client)}, ${lit(day(43))}, null, null, 'Headshots', 'Pat', 'Just asking about prices', null)`);
    const states = () => sql(`select status, dismiss_reason, shoot_id is not null as made from public.booking_proposals where client = ${lit(client)} order by source_id`);
    const page = await as('owner');
    await open(page);
    const inbox = page.locator('#sec-toticket .tm-card', { hasText: client });
    await expect(inbox).toHaveCount(2);

    // Make ticket: the sheet is filled in from the text, with the person it named.
    await inbox.filter({ hasText: 'Can you do the 3 PM?' }).getByRole('button', { name: 'Make ticket' }).click();
    const sheet = page.getByRole('dialog', { name: `Ticket for ${client}` });
    await expect(sheet.getByLabel('Type')).toHaveValue('Headshots');
    await expect(sheet.getByLabel('Date')).toHaveValue(day(42));
    await expect(sheet.getByLabel('Start')).toHaveValue('15:00');
    await expect(sheet.getByRole('checkbox', { name: /E2E Crew One/ })).toBeChecked();
    await sheet.getByRole('button', { name: 'Create' }).click();
    await expect(sheet).toBeHidden();
    await quiet(job);
    await ready(page);
    await expect(inbox).toHaveCount(1);
    expect(await shootPart(job)).toMatchObject({ status: 'grabbed', person_id: account('crew1').personId });

    // Dismiss the other one, with a reason.
    await inbox.getByRole('button', { name: 'Dismiss' }).click();
    const why = page.getByRole('dialog', { name: `Dismiss ${client}?` });
    await why.getByLabel('Reason (optional)').fill('Not a booking');
    await why.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(inbox).toBeHidden();
    expect(await states()).toEqual([
      { status: 'added', dismiss_reason: null, made: true },
      { status: 'not_shoot', dismiss_reason: 'Not a booking', made: false },
    ]);
  } finally {
    await clean(job, client);
  }
});

test('partner reads Tickets without buttons; crew have no Tickets and the server says no', async ({ as }) => {
  const partner = await as('partner');
  await open(partner);
  await expect(partner.locator('.tm-row').first()).toBeVisible();
  await expect(partner.getByRole('button', { name: 'New ticket' })).toHaveCount(0);
  await expect(partner.locator('#sec-toticket')).toHaveCount(0);
  await expect(partner.locator('.tm-row button, .tm-row input')).toHaveCount(0);

  const crew = await as('crew1');
  await expect(title(crew)).toHaveText('Home');
  await crew.goto('/?tab=tickets');
  await expect(title(crew)).toHaveText('Home');
  const ticket = (await sql<{ id: string }>(`select id from public.tickets where status = 'open' limit 1`))[0].id;
  for (const page of [partner, crew]) {
    const res = await expectConsole(page, /status of 40[013]/, () => page.evaluate(async (t) => {
      type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown; error: { message: string } | null }> };
      const sb = (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase;
      const list = (await sb.rpc('tm_list', {})).data, inbox = (await sb.rpc('tm_inbox', {})).data;
      return { list: Array.isArray(list), inbox, remove: (await sb.rpc('tm_remove', { ids: [t] })).error?.message ?? null };
    }, ticket));
    expect(res).toEqual({ list: page === partner, inbox: [], remove: 'OWNER_ONLY' });
  }
  expect((await sql<{ status: string }>(`select status from public.tickets where id = ${lit(ticket)}`))[0].status).toBe('open');
});
