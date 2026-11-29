import { expect, test } from '@playwright/test';

/**
 * Read-only journeys: safe to run against production on a schedule (they create nothing).
 *   BASE_URL=https://snow-itsm.azurewebsites.net SMOKE_EMAIL=... SMOKE_PASSWORD=... npx playwright test smoke
 * Defaults to the demo agent account when no credentials are given.
 */
const remote = !!process.env.BASE_URL;
// Against a remote site (production) there are no demo accounts: authenticated journeys need SMOKE_EMAIL / SMOKE_PASSWORD.
const email = process.env.SMOKE_EMAIL ?? (remote ? '' : 'agent.desk@example.test');
const password = process.env.SMOKE_PASSWORD ?? (remote ? '' : 'Passw0rd!');
const haveLogin = !!email && !!password;

test.describe('smoke @smoke', () => {
  test('the API is healthy and documented', async ({ request }) => {
    const health = await request.get('/api/v1/health');
    expect(health.ok()).toBeTruthy();
    expect(await health.json()).toMatchObject({ status: 'ok' });
    const cfg = await request.get('/api/v1/auth/config');
    expect(cfg.ok()).toBeTruthy();
    expect((await request.get('/api/v1/incidents')).status()).toBe(401); // the API refuses anonymous callers
  });

  test('the sign-in page loads', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByLabel('Email')).toBeVisible();
  });

  test('a user can sign in and see their queue', async ({ page }) => {
    test.skip(!haveLogin, 'set SMOKE_EMAIL and SMOKE_PASSWORD to run authenticated smoke tests');
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Incidents' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('row').nth(1)).toBeVisible(); // at least one ticket row
  });

  test('the service catalog is browsable', async ({ page }) => {
    test.skip(!haveLogin, 'set SMOKE_EMAIL and SMOKE_PASSWORD to run authenticated smoke tests');
    await page.goto('/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 }); // wait for the session before navigating on
    await page.goto('/portal/catalog');
    await expect(page.getByRole('heading', { name: 'Service catalog' })).toBeVisible();
    await expect(page.getByRole('link', { name: /New laptop/ })).toBeVisible();
  });
});
