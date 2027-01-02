// Playwright config for the smoke test only (e2e/smoke.spec.ts, F69): builds the app against the
// fake Supabase (https://fake.supabase.co, answered in the browser by e2e/fake.ts) into
// dist-smoke/ and serves it. No keys, no staging, no Netlify.
// Local runs without Playwright's own browser download: E2E_CHROME=/path/to/chrome.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: ['smoke.spec.ts', 'focus.spec.ts', 'deliveries.spec.ts', 'money.spec.ts', 'edits.spec.ts', 'partnermoney.spec.ts', 'availability.spec.ts', 'hours.spec.ts', 'claim.spec.ts'], // focus (F72), deliveries (0088/0089) and the money rule use the same fake
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4174',
    trace: 'retain-on-failure',
    launchOptions: process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : {},
  },
  projects: [
    { name: 'phone', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: 'VITE_SUPABASE_URL=https://fake.supabase.co VITE_SUPABASE_ANON_KEY=fake npx vite build --outDir dist-smoke --emptyOutDir && npx vite preview --outDir dist-smoke --port 4174 --strictPort',
    cwd: '..', // the repo root (this file sits in e2e/)
    url: 'http://localhost:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
