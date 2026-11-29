import { defineConfig, devices } from '@playwright/test';

const CI = !!process.env.CI;
const baseURL = process.env.BASE_URL ?? 'http://localhost:3300';

/**
 * Browser tests run against the production-style build: the API serves the built web app, so the
 * browser sees one origin exactly like the Azure site.
 *   local:  start a database (npm run db:local), migrate + seed, build (npm run build:serve), then `npm test -w e2e`
 *   remote: BASE_URL=https://... npx playwright test smoke   (read-only journeys only)
 * Set ALL_BROWSERS=1 to also run Firefox and WebKit.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Tests share one database and the event pipeline is asynchronous, so run them one at a time.
  fullyParallel: false,
  workers: 1,
  retries: CI ? 1 : 0,
  forbidOnly: CI,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ['junit', { outputFile: 'results/junit.xml' }],
    ...(CI ? ([['github']] as const) : []), // failures appear as annotations on the GitHub run
  ],
  globalTeardown: './support/teardown.ts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(process.env.ALL_BROWSERS
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
          { name: 'webkit', use: { ...devices['Desktop Safari'] } },
        ]
      : []),
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: 'node ../apps/api/dist/main',
        url: `${baseURL}/api/v1/health`,
        env: { PORT: '3300', NODE_ENV: 'production', WEB_ORIGIN: baseURL, AUTH_RATE_LIMIT: '100000', ENABLE_API_DOCS: '1', ...(process.env as Record<string, string>) },
        reuseExistingServer: !CI,
        timeout: 90_000,
      },
});
