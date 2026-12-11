// The signed-out login page, served with the production Content-Security-Policy from
// netlify.toml (vite preview sends none), prints no console errors at all: CSP warnings
// included, which every other test ignores.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const CSP = /Content-Security-Policy\s*=\s*"([^"]+)"/.exec(readFileSync('netlify.toml', 'utf8'))?.[1];

test('login page: no console errors under the live CSP', async ({ browser }, info) => {
  expect(CSP, 'CSP in netlify.toml').toBeTruthy();
  const { viewport, isMobile, hasTouch } = info.project.use;
  const ctx = await browser.newContext({ viewport, isMobile, hasTouch, baseURL: 'http://localhost:4173' });
  try {
    // Every response from the app's own server gets the header Netlify would add.
    await ctx.route('http://localhost:4173/**', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': CSP! } });
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => { try { localStorage.setItem('crewhub-install-seen', '1'); } catch { /* ignore */ } });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in to Slate' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Email me a link' })).toBeVisible();
    await page.waitForTimeout(1_000); // late errors (fonts, service worker)
    const seen = [...errors];
    // The header really is on: an inline style added now is refused (and logged).
    await page.evaluate(() => { const st = document.createElement('style'); st.textContent = 'body{outline:1px solid red}'; document.head.append(st); });
    await expect.poll(() => errors.length, { message: 'CSP refused an inline style' }).toBeGreaterThan(seen.length);
    expect(await page.evaluate(() => getComputedStyle(document.body).outlineStyle)).not.toBe('solid');
    expect(seen, 'console errors on the login page').toEqual([]);
  } finally {
    await ctx.close();
  }
});
