// Remote (cockpit since 0065), Assign ▾ and grey tickets on Schedule (0052, F33, F52). Owner only.
//   * Office → Remote is the cockpit: panels 01 TODAY, 02 AGENTS … 10 DROP. Refresh is an instant press
//     (0070): the database answers it, so it works on staging too, and the button shows the answer.
//   * The old sync / crew / sales buttons sit folded under System; Health check runs there (the
//     `remote` Edge Function) and its result shows. Crew and partner can't call remote_run.
//   * All tickets → Assign ▾ puts someone on a part; Unassign has Undo (nothing sent), then sticks.
//   * Schedule shows open booking proposals as grey tickets to Zuhayr only; Not a shoot hides one.
import { test, expect, title, toast, ready, goTab, rowWith, undo, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { account, day, dropJob, lit, makeJob, sql, tag } from './staging';

/** Office → Remote, then open the folded System block (the old remote, loaded when opened). */
async function openSystem(page: Page) {
  await page.locator('#ck-system > summary').click();
  const remote = page.locator('#ck-system').getByRole('region', { name: 'Remote control' });
  await expect(remote).toBeVisible();
  await ready(page);
  return remote;
}

const rpc = (page: Page, fn: string, args: Record<string, unknown> = {}) => page.evaluate(async ([f, a]) => {
  type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown; error: { message: string } | null }> };
  const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc(f as string, a as object);
  return { data, error: error?.message ?? null };
}, [fn, args] as const);

test('owner: Remote → Health check runs and shows its result; crew and partner cannot run it', async ({ as }) => {
  const owner = account('owner').personId!;
  // One run per action every 2 minutes: clear this test's own recent Health runs first.
  await sql(`delete from public.remote_runs where action = 'health' and by_person = ${lit(owner)} and started_at > now() - interval '3 minutes'`);
  // Only the run this test starts (older Health runs stay in the log).
  const [{ t0 }] = await sql<{ t0: string }>('select now()::text as t0');
  const last = async () => (await sql<{ status: string; result: string | null }>(
    `select status, result from public.remote_runs where action = 'health' and started_at > ${lit(t0)}::timestamptz
      order by started_at desc limit 1`))[0] ?? null;

  const page = await as('owner');
  await expect(title(page)).toHaveText('Home');
  await ready(page);
  // F49 (0063): Home shows only a Remote status strip; "Open Remote" opens Office → Remote.
  await expect(page.locator('#main').getByRole('region', { name: 'Remote control' })).toHaveCount(0);
  await page.getByRole('group', { name: 'Remote status' }).locator('#rs-open').click();
  await expect(title(page)).toHaveText('Remote');
  await ready(page);
  const remote = await openSystem(page); // F52: under System on the cockpit
  // F47 (0062): compact rows; Health check is a row in Data (open by default) with its own Run.
  const row = remote.locator('#rc-data #rc-row-health');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Health check', exact: true }).click();
  // The function answers through pg_net; the panel looks again 5 s after the tap, then every 30 s.
  await expect.poll(async () => (await last())?.status ?? 'not started', { timeout: 60_000, intervals: [2_000] }).toMatch(/^(ok|error)$/);
  const r = await last();
  expect(r?.result, 'Health check result (remote_done keeps it since 0061)').toBeTruthy();
  await page.reload(); // don't wait on the 30 s re-check
  await ready(page);
  const fresh = (await openSystem(page)).locator('#rc-data #rc-row-health');
  await expect(fresh.getByRole('img', { name: r!.status === 'ok' ? 'Done' : 'Failed' })).toBeVisible();
  await expect(fresh.locator('.rc-res2')).toHaveText(r!.result!);

  for (const who of ['crew1', 'partner'] as const) {
    const p = await as(who);
    await expect(title(p)).not.toHaveText('');
    await expect(p.getByRole('region', { name: 'Remote control' })).toHaveCount(0);
    const run = await expectConsole(p, /status of (400|401|403)/, () => rpc(p, 'remote_run', { action: 'health' }));
    expect(run.error, `${who} remote_run`).toContain('OWNER_ONLY');
    expect((await rpc(p, 'remote_state')).data, `${who} remote_state`).toBeNull();
    expect((await rpc(p, 'remote_panel')).data ?? null, `${who} remote_panel`).toBeNull();
  }
});

test('owner: All tickets → Assign ▾ assigns a part; Unassign with Undo changes nothing, then takes it off', async ({ as, phone }) => {
  const job = `E2E job ${tag()}`;
  await makeJob(job, 8, '2 PM', '4 PM');
  const holder = async () => (await sql<{ status: string; mine: boolean | null }>(
    `select status, person_id = ${lit(account('crew1').personId)} as mine from public.tickets where title = ${lit(job)}`))[0];
  try {
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Jobs', phone);
    await owner.getByRole('tablist', { name: 'Jobs' }).getByRole('tab', { name: /^All tickets/ }).click();
    await ready(owner);

    await owner.getByRole('button', { name: `Assign ${job}`, exact: true }).click();
    const panel = owner.getByRole('group', { name: `Assign ${job}`, exact: true });
    await expect(panel).toContainText('Shoot: open. Tap a name to assign.');
    await panel.locator('.am-pick').filter({ hasText: 'E2E Crew One' }).click();
    const anyway = owner.getByRole('button', { name: 'Assign anyway' });
    if (await anyway.waitFor({ timeout: 1_500 }).then(() => true, () => false)) await anyway.click();
    await expect(toast(owner)).toContainText('Assigned to E2E. They get a notification and a Got it on Home.');
    expect(await holder()).toEqual({ status: 'grabbed', mine: true });
    await ready(owner);

    // Unassign, then Undo: nothing goes to the server.
    const reopen = async () => {
      await owner.getByRole('button', { name: `Change who has ${job}`, exact: true }).click();
      await expect(panel.locator('.am-holder')).toContainText('E2E Crew One');
      await panel.getByRole('button', { name: 'Unassign', exact: true }).click();
      await expect(toast(owner)).toContainText(`E2E is off ${job}.`);
    };
    await reopen();
    await undo(owner).click();
    await expect(toast(owner)).toContainText('Undone.');
    await owner.waitForTimeout(7_000);
    expect(await holder(), 'unassigned despite Undo').toEqual({ status: 'grabbed', mine: true });

    // Unassign again and let it go through.
    await reopen();
    await expect.poll(holder, { timeout: 20_000 }).toEqual({ status: 'open', mine: null });
  } finally {
    await dropJob(job);
  }
});

test('Schedule: grey ticket for an open proposal (owner only); Not a shoot hides it after the Undo window', async ({ as, phone }) => {
  const client = `E2E Prospect ${tag()}`;
  const [{ id }] = await sql<{ id: string }>(`insert into public.booking_proposals (source, source_id, client, day, start_time, place, kind)
    values ('Lead', ${lit('e2e-' + client)}, ${lit(client)}, ${lit(day(2))}, '2 PM', '880 Main St, Frisco', 'Video') returning id`);
  const status = async () => (await sql<{ status: string }>(`select status from public.booking_proposals where id = ${lit(id)}`))[0].status;
  try {
    // Crew: no grey tickets, on the screen or from the API.
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await goTab(crew, 'Schedule', phone);
    await expect(crew.locator('#gt-' + id)).toHaveCount(0);
    await expect(crew.locator('#main')).not.toContainText(client);
    const x = await rpc(crew, 'schedule_extras', { from_day: day(0), to_day: day(30) });
    expect(JSON.stringify(x.data ?? null), 'schedule_extras for crew').not.toContain(client);

    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Schedule', phone);
    // Laptops open Schedule on Month, where a grey ticket is only a name in its day: use List.
    await owner.getByRole('tablist', { name: 'View' }).getByRole('tab', { name: 'List', exact: true }).click();
    await ready(owner);
    const card = owner.locator('#gt-' + id);
    await expect(card).toContainText('From Leads · not confirmed');
    await expect(card).toContainText(client);
    await expect(card).toContainText('2 PM');
    await expect(card.getByRole('button', { name: 'Confirm' })).toBeVisible();
    await card.getByRole('button', { name: 'Not a shoot' }).click();
    await expect(toast(owner)).toContainText(`Not a shoot: ${client}.`);
    expect(await status(), 'sent before the Undo window closed').toBe('open');
    await expect.poll(status, { timeout: 20_000 }).toBe('not_shoot');
    await owner.reload();
    await ready(owner);
    await expect(owner.locator('#main')).not.toContainText(client); // gone from every view
  } finally {
    await sql(`delete from public.booking_proposals where id = ${lit(id)}`);
  }
});

test('Remote cockpit: the panels show, and Refresh is answered at once from Slate', async ({ as, phone }) => {
  const owner = account('owner').personId!;
  // Refresh is allowed once a minute: clear this test's own recent presses first.
  await sql(`delete from public.remote_commands where kind = 'refresh' and created_by = ${lit(owner)} and created_at > now() - interval '2 minutes'`);
  const [{ t0 }] = await sql<{ t0: string }>('select now()::text as t0');
  const press = async () => (await sql<{ status: string; error: string | null }>(
    `select status, error from public.remote_commands where kind = 'refresh' and created_at > ${lit(t0)}::timestamptz order by created_at desc limit 1`))[0] ?? null;

  const page = await as('owner');
  await expect(title(page)).toHaveText('Home');
  await goTab(page, 'Remote', phone);
  // F68: the panels sit in folding groups, most used first. The CLOSE IT banner stays above them.
  const groups = ['Schedule', 'Sales', 'Money', 'Agents', 'Crew', 'Health', 'Office'];
  await expect(page.locator('#sec-remote details.ck-grp > summary > h2')).toHaveText(groups);
  for (const g of ['schedule', 'sales', 'money', 'agents']) await expect(page.locator(`#ck-g-${g}`), `${g} starts open`).toHaveAttribute('open', '');
  const panels = ['NEXT SHOOT', 'DROP', 'APPROVE', 'DECISIONS', 'MONEY', 'AGENTS', 'COMMAND', 'ACTIONS', 'MASTER', 'LOG', 'HEALTH'];
  // F72: AGENT ASKS / ONBOARDING (the asks that left Home) show under DECISIONS only when something waits.
  await expect(page.locator('#sec-remote .ck-panel:not(.ra):not(.skel) > .ck-ph > h2')).toHaveText(panels);
  for (const name of ['NEXT SHOOT', 'AGENTS', 'APPROVE']) await expect(page.getByRole('heading', { name, exact: true }), `panel ${name}`).toBeVisible();
  // Crew and Office are links to the pages that overlapped with Remote.
  await page.locator('#ck-g-office > summary').click();
  await expect(page.locator('#ck-g-office .ck-link[data-tab="dash"]')).toBeVisible();
  await expect(page.locator('#ck-system > summary')).toHaveText('System: sync, crew and sales buttons');

  await page.locator('#ck-m-refresh').click();
  await expect.poll(async () => (await press())?.status ?? 'none', { timeout: 60_000, intervals: [2_000] }).toBe('done'); // 0070: answered in the database, no helper needed
  expect((await press())?.error).toBeNull();
  await expect(async () => {
    await page.reload();
    await ready(page);
    await expect(page.locator('#ck-m-refresh')).toContainText('Agents: ', { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });

  // Crew and partner: no cockpit.
  for (const who of ['crew1', 'partner'] as const) {
    const p = await as(who);
    await expect(title(p)).not.toHaveText('');
    expect((await rpc(p, 'cockpit_panel')).data ?? null, `${who} cockpit_panel`).toBeNull();
  }
});

test('F36/F47: owner gets the Remote screen (status strip, Sync everything, groups, run log of 25 at most) and Agents Cards | Feed; crew get no Remote', async ({ as, phone }) => {
  const owner = await as('owner');
  await expect(title(owner)).toHaveText('Home');
  await goTab(owner, 'Remote', phone);
  const remote = await openSystem(owner); // F52: the old remote is folded under System
  for (const g of ['Data', 'Crew', 'Sales', 'Autopilot']) { // F70: Agents moved to the Agents board
    // Match the label span only: the summary also holds a chip ('1 failed', 'Running', '3 on') that depends on staging state.
    await expect(remote.locator('details.rc-group > summary > .klbl').filter({ hasText: new RegExp(`^${g}$`) }), `group ${g}`).toHaveCount(1);
  }
  await expect(remote.locator('#rc-data')).toHaveAttribute('open', ''); // Data starts open
  await expect(remote.locator('#rc-data #rc-row-health').getByRole('button', { name: 'Health check', exact: true })).toBeVisible();
  await expect(remote.getByRole('group', { name: 'Status' })).toBeVisible(); // F47 status strip
  await expect(remote.getByRole('button', { name: /^Sync everything/ })).toBeVisible();
  const log = remote.locator('details.rc-log > summary');
  if (await log.count()) {
    const n = Number(/\((\d+)\)/.exec((await log.textContent()) ?? '')?.[1] ?? '0');
    expect(n, 'run log length').toBeGreaterThan(0);
    expect(n, 'run log length').toBeLessThanOrEqual(25);
  }

  // Sales desk → Agents: Cards | Feed. (F70: #/command/agents opens the Agents board now.)
  await owner.goto('/?tab=salesdesk');
  await expect(title(owner)).toHaveText('Sales desk');
  await ready(owner);
  await owner.getByRole('tablist', { name: 'Sales desk' }).getByRole('tab', { name: /^Agents/ }).click();
  const sw = owner.getByRole('group', { name: 'Agents view' });
  await expect(sw.getByRole('button', { name: 'Cards' })).toHaveAttribute('aria-pressed', 'true');
  await sw.getByRole('button', { name: /^Feed/ }).click();
  await expect(owner.getByRole('group', { name: 'Agents view' }).getByRole('button', { name: /^Feed/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(owner.getByRole('button', { name: 'Tell everyone', exact: true })).toHaveCount(0); // that's on Cards

  // Crew: no Remote module, by nav or link.
  const crew = await as('crew1');
  await expect(title(crew)).toHaveText('Home');
  expect(await crew.locator('nav.side .nav-item .lbl').allTextContents()).not.toContain('Remote');
  await crew.goto('/?tab=remote');
  await expect(title(crew)).not.toHaveText('Remote');
  await ready(crew);
  await expect(crew.getByRole('region', { name: 'Remote control' })).toHaveCount(0);
});
