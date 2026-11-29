import { expect, test } from '@playwright/test';

/**
 * Read-only journeys: safe to run against production on a schedule (they create nothing).
 *   BASE_URL=https://snow-itsm.azurewebsites.net SMOKE_EMAIL=... SMOKE_PASSWORD=... npx playwright test smoke
 * Defaults to the demo agent account when no credentials are given.
 */
const email = process.env.SMOKE_EMAIL ?? 'agent.desk@example.test';
const password = process.env.SMOKE_PASSWORD ?? 'Passw0rd!';

test.describe('smoke @smoke', () => {
  test('the API is healthy and documented', async ({ request }) => {
    const health = await request.get('/api/v1/health');
    expect(health.ok()).toBeTruthy();
    expect(await health.json()).toEqual({ status: 'ok' });
    expect((await request.get('/api/docs-json')).ok()).toBeTruthy();
  });

  test('the web app loads and a user can sign in and see their queue', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Incidents' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('row').nth(1)).toBeVisible(); // at least one ticket row
  });

  test('the service catalog is browsable', async ({ page }) => {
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
