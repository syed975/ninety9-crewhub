// Shared test setup: sign in as a test account, move between tabs, and the checks every
// screen gets (no console errors, no sideways scrolling on a phone).
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { account, type Creds, type Who } from './staging';

// The only console error allowed: the CSP inline-style warning some browser panes print.
const IGNORE = /Content Security Policy.*style|style-src/i;
// While a test has a page offline (goOffline), network errors are expected for that page.
const NETWORK = /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|Failed to fetch|NetworkError|WebSocket|net::ERR_/i;
const offline = new WeakSet<Page>();
const allowed = new WeakMap<Page, RegExp>();

interface Fixtures {
  /** A new signed-in page (own browser context) for a test account or a fresh login. */
  as: (who: Who | Creds) => Promise<Page>;
  /** Console errors and page errors seen on any page in this test. Must be empty at the end. */
  errors: string[];
  phone: boolean;
}

export const test = base.extend<Fixtures>({
  phone: async ({}, use, info) => { await use(info.project.name === 'phone'); },
  errors: async ({}, use) => {
    const list: string[] = [];
    await use(list);
    expect(list, 'console errors').toEqual([]);
  },
  as: async ({ browser, errors }, use, info) => {
    const opened: { close: () => Promise<void> }[] = [];
    const { viewport, isMobile, hasTouch } = info.project.use;
    await use(async (who) => {
      const creds = typeof who === 'string' ? account(who) : who;
      const ctx = await browser.newContext({ viewport, isMobile, hasTouch, baseURL: 'http://localhost:4173' });
      opened.push(ctx);
      const page = await ctx.newPage();
      const label = creds.email.split('@')[0];
      const expected = (t: string) => IGNORE.test(t) || (offline.has(page) && NETWORK.test(t)) || !!allowed.get(page)?.test(t);
      // "Failed to load resource" doesn't say which; add the request path (no query string).
      page.on('console', (m) => {
        if (m.type() !== 'error' || expected(m.text())) return;
        const url = m.location().url, path = /Failed to load resource/.test(m.text()) && url ? ` (${url.split('?')[0].replace(/^https?:\/\/[^/]+/, '')})` : '';
        errors.push(`${label}: ${m.text()}${path}`);
      });
      // A 5xx from the API, or a refused RPC (4xx): print its body (PostgREST gives the Postgres code, e.g. 57014 for a
      // statement timeout) so the run log says why, not only "status of 500".
      page.on('response', (r) => {
        if (r.status() < 400 || (r.status() < 500 && !/\/rest\/v1\/rpc\//.test(r.url())) || !/\/(rest|auth|functions)\/v1\//.test(r.url())) return;
        void r.text().then((b) => console.log(`[http ${r.status()}] ${label} ${r.request().method()} ${r.url().split('?')[0].replace(/^https?:\/\/[^/]+/, '')} ${r.status()} ${b.slice(0, 300)}`), () => {});
      });
      page.on('pageerror', (e) => { if (!expected(e.message)) errors.push(`${label}: ${e.message}`); });
      page.on('dialog', (d) => void d.accept()); // confirm() on claim and cancel buttons
      await signIn(page, creds);
      return page;
    });
    for (const c of opened) await c.close();
  },
});
export { expect };

// Password sign-in, in the page, through the app's own Supabase client (exposed only in the
// VITE_E2E=1 staging build). Skips the one-time "add to Home Screen" guide. Then reload.
async function signIn(page: Page, c: Creds): Promise<void> {
  await page.addInitScript(() => { try { localStorage.setItem('crewhub-install-seen', '1'); } catch { /* ignore */ } });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as unknown as { __crewhubSupabase?: unknown }).__crewhubSupabase));
  const err = await page.evaluate(async ([email, password]) => {
    type Sb = { auth: { signInWithPassword: (x: { email: string; password: string }) => Promise<{ error: { message: string } | null }> } };
    const { error } = await (window as unknown as { __crewhubSupabase: Sb }).__crewhubSupabase.auth.signInWithPassword({ email, password });
    return error ? error.message : null;
  }, [c.email, c.password]);
  if (err) throw new Error(`Sign-in failed for ${c.email}: ${err}`);
  await page.reload();
}

/** The open tab's name: the h1 in the top bar. */
export const title = (page: Page) => page.getByRole('heading', { level: 1 }).first();
/** The short status message after an action (role=status, aria-live). */
export const toast = (page: Page) => page.getByRole('status').and(page.locator('.toast'));

/** Wait until the open tab has finished loading (nothing busy, no saved snapshot showing). */
export async function ready(page: Page): Promise<void> {
  await expect(page.locator('header.topbar')).not.toHaveClass(/loading/);
  const busy = page.locator('#main [aria-busy="true"], #main [inert]');
  try {
    await expect(busy).toHaveCount(0);
  } catch {
    // Known flake (reported): Home can stay on its loading skeleton when its first fetch fails
    // and there's no saved copy yet; it never retries. Reload once, and note it on the test.
    test.info().annotations.push({ type: 'reloaded', description: `stuck loading on ${await title(page).textContent()}` });
    await page.reload();
    await expect(page.locator('header.topbar')).not.toHaveClass(/loading/);
    await expect(busy).toHaveCount(0);
  }
}

/** Answer an ask-once bottom sheet (lib/ask.ts) by tapping its button. */
export async function answer(page: Page, button: string): Promise<void> {
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: button, exact: true }) }).last();
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: button, exact: true }).click();
  await expect(sheet).toBeHidden();
}

/** Take a page's network away (or give it back). Network console errors are expected meanwhile. */
export async function goOffline(page: Page, on: boolean): Promise<void> {
  if (on) offline.add(page);
  await page.context().setOffline(on);
  if (!on) setTimeout(() => offline.delete(page), 5000); // reconnect noise settles
}

const exact = (s: string) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

// The laptop sidebar holds every tab this person has (bar tabs first, then the hub groups). It is
// in the page on phones too (hidden), where the same tabs are reached from Me → Everything else.
const sideItem = (page: Page, label: string) => page.locator('nav.side .nav-item').filter({ has: page.locator('.lbl', { hasText: exact(label) }) });

/** Every tab label this person has, in sidebar order (a label can appear twice, e.g. the owner's two "Team"s). */
export const navLabels = (page: Page) => page.locator('nav.side .nav-item .lbl').allTextContents();

/**
 * Open a tab: the bottom bar on a phone when it's there, the sidebar on a laptop, otherwise the
 * same in-app navigation the Me list uses. A label that appears twice opens the last one.
 */
export async function goTab(page: Page, label: string, phone: boolean): Promise<void> {
  const inBar = page.locator('nav.tabbar .nav-item').filter({ has: page.locator('.lbl', { hasText: exact(label) }) });
  if (phone && await inBar.count()) await inBar.first().click();
  else if (!phone) await sideItem(page, label).last().click();
  else await sideItem(page, label).last().dispatchEvent('click');
  await expect(title(page)).toHaveText(label);
  await ready(page);
}

/** Phone: bottom bar with exactly these 4 tabs, no sidebar. Laptop: sidebar (bar tabs first), no bottom bar. */
export async function checkLayout(page: Page, phone: boolean, bar: string[]): Promise<void> {
  if (phone) {
    await expect(page.locator('nav.tabbar')).toBeVisible();
    await expect(page.locator('nav.side')).toBeHidden();
    expect(await page.locator('nav.tabbar .nav-item .lbl').allTextContents()).toEqual(bar);
  } else {
    await expect(page.locator('nav.side')).toBeVisible();
    await expect(page.locator('nav.tabbar')).toBeHidden();
    expect((await navLabels(page)).slice(0, bar.length)).toEqual(bar);
  }
}

/** Phone only: the page must not scroll sideways. */
export async function noOverflow(page: Page, phone: boolean, where: string): Promise<void> {
  if (!phone) return;
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(extra, `horizontal overflow on ${where}`).toBeLessThanOrEqual(0);
}

/**
 * Everything a person can read on the page right now (open folds included), in LOWER CASE:
 * innerText follows CSS text-transform, and the theme upper-cases some labels. Compare with
 * lower-case needles (or case-insensitive regexes).
 */
export async function pageText(page: Page): Promise<string> {
  return page.evaluate(() => {
    document.querySelectorAll('details').forEach((d) => { d.open = true; });
    return document.body.innerText.toLowerCase();
  });
}

/** Open a fold (<details>) by its summary text. */
export const fold = (scope: Page | Locator, text: string) => scope.locator('summary').filter({ hasText: text }).first();

/** Run fn while a console error matching re is expected on this page (a request meant to fail).
 *  Kept for 5 s after: on a slow staging the browser logs the failed request after fn returns. */
export async function expectConsole<T>(page: Page, re: RegExp, fn: () => Promise<T>): Promise<T> {
  allowed.set(page, re);
  try { return await fn(); } finally { setTimeout(() => allowed.delete(page), 5000); }
}

/** Visit every tab this person has (by sidebar position, so repeated labels work); run check(label, text) on each. */
export async function eachTab(page: Page, phone: boolean, check: (label: string, text: string) => void | Promise<void>): Promise<string[]> {
  const labels = await navLabels(page);
  for (let i = 0; i < labels.length; i++) {
    await page.locator('nav.side .nav-item').nth(i).dispatchEvent('click');
    await expect(title(page)).toHaveText(labels[i]);
    await ready(page);
    await noOverflow(page, phone, labels[i]);
    await check(labels[i], await pageText(page));
  }
  return labels;
}

/** The nearest element around `text` that also holds a button named `button` (a card or row). */
export const rowWith = (scope: Page | Locator, text: string, button: string | RegExp) =>
  scope.getByText(text).first().locator(
    typeof button === 'string'
      ? `xpath=ancestor::*[.//button[normalize-space()="${button}"]][1]`
      : 'xpath=ancestor::*[.//button][1]');

/** The Undo button on the toast after a reversible tap (src/lib/undo.ts). */
export const undo = (page: Page) => page.locator('.toast').getByRole('button', { name: 'Undo' });
