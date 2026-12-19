// Agents center (0042, F25) and hash deep links (F24). Owner: #/command/agents opens Sales desk
// on its Agents tab, agents grouped by kind, and Tell everyone's confirm sheet lists exactly the
// active agents (cancelled here, so nothing is queued for the brain). Crew and partner: no
// Sales desk by tab or link, and the API refuses them.
import { test, expect, title, toast, ready, expectConsole } from './app';
import type { Page } from '@playwright/test';
import { sql } from './staging';

const KIND_LABEL: Record<string, string> = { sales: 'Sales', research: 'Research', desk: 'Deals desk', ops: 'Ops', build: 'Build' };
const commands = async () => (await sql<{ n: number }>('select count(*)::int as n from public.agent_commands'))[0].n;

async function agentsByLink(page: Page): Promise<void> {
  await page.goto('/#/command/agents');
  await expect(title(page)).toHaveText('Sales desk');
  await ready(page);
}

test('owner: #/command/agents opens Agents, grouped by kind; Tell everyone lists the active agents', async ({ as }) => {
  const agents = await sql<{ name: string; kind: string; active: boolean }>('select name, kind, active from public.sales_agents order by sort, name');
  const on = agents.filter((a) => a.active);
  expect(on.length, 'active agents on staging (0042 seeds them)').toBeGreaterThan(0);
  const before = await commands();

  const owner = await as('owner');
  await expect(title(owner)).toHaveText('Home');
  await agentsByLink(owner);
  await expect(owner.getByRole('heading', { name: 'Agents', level: 2 })).toBeVisible();
  await expect(owner.getByRole('tablist', { name: 'Sales desk' }).getByRole('tab', { name: /^Agents/ })).toHaveAttribute('aria-selected', 'true');
  expect(new URL(owner.url()).hash, 'the hash is read once and removed').toBe('');

  // One group per kind that has agents, each holding exactly that kind's agents.
  const kinds = [...new Set(agents.map((a) => a.kind))];
  for (const k of kinds) {
    const g = owner.getByRole('region', { name: KIND_LABEL[k], exact: true });
    await expect(g, `group ${k}`).toBeVisible();
    await expect(g.locator('.sd-ghead .chip')).toHaveText(String(agents.filter((a) => a.kind === k && a.active).length));
    for (const a of agents.filter((x) => x.kind === k)) await expect(g.locator('.sd-nm').filter({ hasText: new RegExp(`^${a.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })).toHaveCount(1);
  }

  // Tell everyone: empty is refused; with text, the sheet names every active agent, by kind.
  await owner.getByRole('button', { name: 'Tell everyone', exact: true }).click();
  await expect(toast(owner)).toContainText('Write what every agent should do.');
  await owner.getByLabel('Command for every agent').fill('E2E: no action needed (cancelled test)');
  await owner.getByRole('button', { name: 'Tell everyone', exact: true }).click();
  const n = `${on.length} agent${on.length === 1 ? '' : 's'}`;
  const sheet = owner.getByRole('dialog', { name: `Send to ${n}` });
  await expect(sheet).toBeVisible();
  const listed = (await sheet.locator('.sd-who li').allInnerTexts()).join('\n');
  for (const a of on) expect(listed, `${a.name} in Tell everyone`).toContain(a.name);
  for (const a of agents.filter((x) => !x.active)) expect(listed, `inactive ${a.name} in Tell everyone`).not.toContain(a.name);
  await expect(sheet.getByRole('button', { name: `Send to ${n}` })).toBeVisible();
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
  expect(await commands(), 'commands queued after Cancel').toBe(before);
});

test('crew and partner never get Sales desk or Agents, by tab, link or API', async ({ as }) => {
  for (const who of ['crew1', 'partner'] as const) {
    const page = await as(who);
    await expect(title(page)).not.toHaveText('');
    await page.goto('/#/command/agents');
    await expect(title(page)).not.toHaveText(/Sales desk|Agents/);
    await ready(page);
    await expect(page.locator('#main')).not.toContainText('Tell everyone');
    await page.goto('/?tab=salesdesk');
    await expect(title(page)).not.toHaveText('Sales desk');
    await ready(page);
    const r = await expectConsole(page, /status of (400|401|403)/, () => page.evaluate(async () => {
      type Sb = { rpc: (f: string, a?: object) => Promise<{ data: unknown; error: { message: string } | null }>;
        from: (t: string) => { select: (c: string) => Promise<{ data: unknown[] | null }> } };
      const sb = (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase;
      const desk = await sb.rpc('sales_desk');
      const cast = await sb.rpc('cc_agent_broadcast', { body: 'E2E should be refused' });
      return { desk: desk.data ?? null, cast: cast.error?.message ?? null, rows: ((await sb.from('sales_agents').select('id')).data ?? []).length };
    }));
    expect(r.desk, `${who} sales_desk`).toBeNull();
    expect(r.cast, `${who} cc_agent_broadcast`).toContain('OWNER_ONLY');
    expect(r.rows, `${who} reading sales_agents`).toBe(0);
  }
});

test('Autopilot is owner only: the screen, the link and the API', async ({ as }) => {
  const owner = await as('owner');
  await expect(title(owner)).toHaveText('Home');
  await owner.goto('/#/autopilot');
  await expect(title(owner)).toHaveText('Autopilot');
  await ready(owner);
  await expect(owner.getByRole('heading', { name: 'Jobs', level: 3 })).toBeVisible(); // the screen loaded (title is the h1)
  await expect(owner.getByRole('switch', { name: /^Deal clock: (on|off)$/ })).toBeVisible();
  await expect(owner.locator('#main')).not.toContainText('Autopilot is for Zuhayr.');

  for (const who of ['crew1', 'partner'] as const) {
    const page = await as(who);
    await expect(title(page)).not.toHaveText('');
    for (const link of ['/#/autopilot', '/?tab=autopilot']) {
      await page.goto(link);
      await expect(title(page)).not.toHaveText('Autopilot');
      await ready(page);
    }
    expect(await page.locator('nav.side .nav-item .lbl').allTextContents(), `${who} nav`).not.toContain('Autopilot');
    const r = await expectConsole(page, /status of (400|401|403)/, () => page.evaluate(async () => {
      type Sb = { rpc: (f: string, a?: object) => Promise<{ data: unknown; error: { message: string } | null }> };
      const sb = (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase;
      return { page: (await sb.rpc('autopilot_page')).data ?? null, set: (await sb.rpc('cc_autopilot_set', { job: 'ops_digest', enabled: false })).error?.message ?? null };
    }));
    expect(r.page, `${who} autopilot_page`).toBeNull();
    expect(r.set, `${who} cc_autopilot_set`).toContain('OWNER_ONLY');
  }
});
