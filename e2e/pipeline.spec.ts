// Pipeline (0057, F39): Zuhayr's board from research to paid, in his bottom bar (Home ·
// Schedule · Pipeline · Team). Crew have no Pipeline: not in the nav, not by link, and
// pipeline_board() gives them nothing. (Huzaifa sees it without money: partner.spec checks
// every partner tab for "$".)
import { test, expect, title, ready, goTab } from './app';

test('owner opens Pipeline from the bar; crew have no Pipeline', async ({ as, phone }) => {
  const owner = await as('owner');
  await expect(title(owner)).toHaveText('Home');
  await goTab(owner, 'Pipeline', phone);
  await expect(owner.locator('#main .pl')).toBeVisible();
  await expect(owner.locator('#main')).not.toContainText("The pipeline didn't load.");
  await expect(owner.locator('#main')).not.toContainText('Pipeline is for Zuhayr and Huzaifa.');
  await expect(owner.getByRole('group', { name: 'Deals per stage' })).toBeVisible(); // the stage counts

  const crew = await as('crew1');
  await expect(title(crew)).toHaveText('Home');
  expect(await crew.locator('nav.side .nav-item .lbl').allTextContents()).not.toContain('Pipeline');
  await crew.goto('/?tab=pipeline');
  await expect(title(crew)).not.toHaveText('Pipeline');
  await ready(crew);
  const r = await crew.evaluate(async () => {
    type Sb = { rpc: (f: string, a: object) => Promise<{ data: unknown; error: { message: string } | null }> };
    const { data, error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc('pipeline_board', { filter: {} });
    return { data: data ?? null, error: error?.message ?? null };
  });
  expect(r.data, 'pipeline_board for crew').toBeNull();
});
