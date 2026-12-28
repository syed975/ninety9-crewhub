// Edit board (0028): send for review needs a valid link; owner request changes needs a note and
// tells the editor; owner approve with a delivery link → Delivered; crew can't deliver their own.
// Uses its own edit ("E2E edit <tag>", held by E2E Crew One) and removes it at the end.
import { test, expect, title, goTab, toast, ready, answer, fold, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { account, day, lit, sql, tag } from './staging';

// List view: every step on one page (the board shows one step at a time on phones).
async function editsList(page: Page, phone: boolean) {
  await goTab(page, 'Edits', phone);
  await page.getByRole('tablist', { name: 'View' }).getByRole('tab', { name: 'List' }).click();
  await ready(page);
}
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true });

/** Open a card's action fold once the screen has settled. A refused action redraws the whole
 *  screen (its message comes as a toast), which closes the fold; clicking the summary while the
 *  old copy is still up would close it instead of opening it. */
async function openFold(page: Page, name: string, summary: string, field: string) {
  await ready(page);
  const c = card(page, name);
  if (!(await c.getByLabel(field).isVisible())) await fold(c, summary).click();
  await expect(c.getByLabel(field)).toBeVisible();
}

async function send(page: Page, name: string, link: string) {
  const c = card(page, name);
  await openFold(page, name, 'Send for review', 'Review link for ' + name);
  await c.getByLabel('Review link for ' + name).fill(link);
  await c.getByRole('button', { name: 'Send', exact: true }).click();
}

test('edit review: link and note required, changes reach the editor, approve delivers, crew cannot deliver', async ({ as, phone }) => {
  const name = `E2E edit ${tag()}`;
  const me = account('crew1').personId!;
  await sql(`
    with t as (insert into public.tickets (part, kind, title, due, est_hours, status, person_id, grabbed_at,
                                           client_id, posted_at, grab_announced_at, reminded_at)
               values ('edit', 'Editing', ${lit(name)}, ${lit(day(4))}, 3, 'grabbed', ${lit(me)}, now(),
                       (select id from public.clients where name = 'Brightpath Fitness' limit 1), now(), now(), now())
               returning id)
    insert into public.edits (ticket_id, person_id, project, client_name, due, status)
    select id, ${lit(me)}, ${lit(name)}, 'Brightpath Fitness', ${lit(day(4))}, 'Not started' from t`);
  const status = async () => (await sql<{ status: string }>(`select status from public.edits where project = ${lit(name)}`))[0].status;
  try {
    const crew = await as('crew1');
    await expect(title(crew)).toHaveText('Home');
    await editsList(crew, phone);

    // A link that isn't Frame.io / Drive / MEGA is refused.
    await send(crew, name, 'https://example.com/cut.mp4');
    await expect(toast(crew)).toContainText('Use an https link to Frame.io, Google Drive or MEGA.');
    expect(await status()).toBe('Not started');
    await send(crew, name, 'https://drive.google.com/file/d/e2e-cut-1/view');
    await expect(toast(crew)).toContainText(`${name}: sent for review`);
    expect(await status()).toBe('In review');

    // Crew can't skip the review by writing the row themselves (guard_edit_review).
    const err = await expectConsole(crew, /status of 400/, () => crew.evaluate(async (project) => {
      type Q = { update: (v: object) => { eq: (c: string, v: string) => Promise<{ error: { message: string } | null }> } };
      const sb = (window as unknown as { __crewhubSupabase: { from: (t: string) => Q } }).__crewhubSupabase;
      const { error } = await sb.from('edits').update({ status: 'Delivered' }).eq('project', project);
      return error?.message ?? null;
    }, name));
    expect(err, 'crew marking their own edit Delivered').not.toBeNull();
    expect(await status()).toBe('In review');

    // Owner: Request changes needs a note; with one, the editor is told.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await editsList(owner, phone);
    const oc = card(owner, name);
    await openFold(owner, name, 'Request changes', 'Changes for ' + name);
    await oc.getByRole('button', { name: 'Send changes' }).click();
    await expect(toast(owner)).toContainText('Say what needs to change.');
    await openFold(owner, name, 'Request changes', 'Changes for ' + name); // the refusal redrew the screen
    await oc.getByLabel('Changes for ' + name).fill('Tighten the intro to 5 seconds.');
    await oc.getByRole('button', { name: 'Send changes' }).click();
    await answer(owner, 'Send changes'); // asks once
    await expect(toast(owner)).toContainText('Changes sent to');
    expect(await status()).toBe('In progress');
    await goTab(crew, 'Inbox', phone);
    await expect(crew.getByRole('button').filter({ hasText: `Changes requested: ${name}` })).toContainText('Tighten the intro');

    // Crew sends again; owner approves with a delivery link → Delivered.
    await editsList(crew, phone);
    await send(crew, name, 'https://drive.google.com/file/d/e2e-cut-2/view');
    await expect(toast(crew)).toContainText('sent for review');
    await expect(card(crew, name)).toContainText('v2'); // second round
    await goTab(owner, 'Home', phone);
    await editsList(owner, phone);
    await openFold(owner, name, 'Approve', 'Delivery link for ' + name);
    await card(owner, name).getByLabel('Delivery link for ' + name).fill('https://mega.nz/file/e2e-final');
    await card(owner, name).getByRole('button', { name: 'Approve and deliver' }).click();
    await answer(owner, 'Approve and deliver'); // asks once
    await expect(toast(owner)).toContainText(`${name}: v2 approved`);
    const [db] = await sql<{ status: string; mega_link: string; revisions: number }>(
      `select status, mega_link, revisions from public.edits where project = ${lit(name)}`);
    expect(db).toEqual({ status: 'Delivered', mega_link: 'https://mega.nz/file/e2e-final', revisions: 1 });

    await goTab(crew, 'Home', phone);
    await editsList(crew, phone);
    await fold(crew, 'Delivered, last 30 days').click();
    await expect(card(crew, name)).toContainText('v2 approved');
  } finally {
    await sql(`delete from public.edits where project = ${lit(name)}; delete from public.tickets where title = ${lit(name)}`);
  }
});
