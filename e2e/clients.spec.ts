// Clients (0037, owner): each client's kind (retainer / marketplace, decides the MEGA folder
// path) and the MEGA sorter's last run. Only Zuhayr changes a kind; partner and crew can't,
// by the screen or the API. The run log is empty on staging (no MEGA secrets there) and only
// Zuhayr can read it. Uses its own client ("E2E client <tag>") and removes it.
import { test, expect, title, toast, goTab, ready, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { lit, sql, tag } from './staging';

const rpc = (page: Page, fn: string, args: Record<string, unknown>) => page.evaluate(async ([f, a]) => {
  type Sb = { rpc: (f: string, a: object) => Promise<{ error: { message: string } | null }> };
  return (await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.rpc(f as string, a as object)).error?.message ?? null;
}, [fn, args] as const);
const rows = (page: Page, table: string) => page.evaluate(async (t) => {
  type Sb = { from: (x: string) => { select: (c: string) => Promise<{ data: unknown[] | null }> } };
  return ((await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from(t).select('*')).data ?? []).length;
}, table);
const kindOf = async (id: string) =>
  (await sql<{ kind: string | null; kind_source: string | null }>(`select kind, kind_source from public.clients where id = ${lit(id)}`))[0];

test('only Zuhayr changes a client kind; MEGA last run (latest row, or the empty state) shows to Zuhayr only', async ({ as, phone }) => {
  const name = `E2E client ${tag()}`;
  const [{ id }] = await sql<{ id: string }>(`insert into public.clients (name, private) values (${lit(name)}, false) returning id`);
  try {
    // The latest sorter run, as Clients should show it (none on a fresh staging; the sorter is
    // prod only since F23, but older runs can be in the log).
    const [last] = await sql<{ ok: boolean; secs: number }>('select ok, round(coalesce(total_ms, 0) / 1000.0)::int as secs from public.mega_runs order by started_at desc limit 1');

    // Owner: Clients shows the empty run log, then sets the kind and hands it back to auto.
    const owner = await as('owner');
    await expect(title(owner)).toHaveText('Home');
    await goTab(owner, 'Clients', phone);
    if (!last) {
      await expect(owner.locator('.ck-run')).toContainText('MEGA last run: none yet');
      await expect(owner.locator('.ck-run')).toContainText('It runs in GitHub Actions once MEGA_EMAIL and MEGA_PASSWORD are set there.');
    } else {
      await expect(owner.locator('.ck-run')).toContainText(`MEGA last run: ${last.ok ? 'ok' : 'failed'}, ${last.secs}s`);
      await expect(owner.locator('.ck-run .chip')).toHaveText(last.ok ? 'OK' : 'Failed');
    }
    const row = owner.locator('.ck-row').filter({ hasText: name });
    await expect(row).toContainText('Retainer');
    await row.getByLabel('Kind for ' + name).selectOption('marketplace');
    await expect(toast(owner)).toContainText(`${name}: marketplace. Folders move on the next MEGA run.`);
    expect(await kindOf(id)).toEqual({ kind: 'marketplace', kind_source: 'owner' });
    await ready(owner);
    await expect(owner.locator('.ck-row').filter({ hasText: name })).toContainText('Set by Zuhayr');
    await owner.locator('.ck-row').filter({ hasText: name }).getByLabel('Kind for ' + name).selectOption('auto');
    await expect(toast(owner)).toContainText(`${name}: back to auto.`);
    expect(await kindOf(id)).toEqual({ kind: null, kind_source: null });

    // Partner and crew: no Clients tab, no run log, no kind change by API (rpc or table).
    for (const who of ['partner', 'crew1'] as const) {
      const page = await as(who);
      await expect(title(page)).not.toHaveText('');
      await page.goto('/?tab=clients');
      await expect(title(page)).not.toHaveText('Clients');
      await ready(page);
      await expect(page.locator('#main')).not.toContainText('MEGA last run');
      expect(await rows(page, 'mega_runs'), `${who} reading mega_runs`).toBe(0);
      const err = await expectConsole(page, /status of 400/, () => rpc(page, 'set_client_kind', { client: id, new_kind: 'marketplace' }));
      expect(err, `${who} set_client_kind`).toContain('OWNER_ONLY');
      await expectConsole(page, /status of (401|403|404)/, () => page.evaluate(async ([cid]) => {
        type Sb = { from: (t: string) => { update: (v: object) => { eq: (c: string, v: string) => Promise<unknown> } } };
        await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.from('clients').update({ kind: 'marketplace', kind_source: 'owner' }).eq('id', cid);
      }, [id]));
      expect(await kindOf(id), `${who} writing clients.kind`).toEqual({ kind: null, kind_source: null });
    }
  } finally {
    await sql(`delete from public.clients where id = ${lit(id)}`);
  }
});
