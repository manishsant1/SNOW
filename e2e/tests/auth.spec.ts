import { expect, test } from '@playwright/test';
import { loginAs, PASSWORD, USERS } from '../support/helpers';

test.describe('authentication and access control', () => {
  test('an end user signs in through the form and lands on the self-service portal', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('Email').fill(USERS.user);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/portal$/);
    await expect(page.getByRole('heading', { name: /how can we help/i })).toBeVisible();
  });

  test('the demo buttons fill the form and an agent lands in the workspace', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Agent', exact: true }).click();
    await expect(page.getByLabel('Email')).toHaveValue('agent.desk@example.test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/incidents/);
    await expect(page.getByRole('heading', { name: 'Incidents' })).toBeVisible();
  });

  test('a wrong password is rejected with a message and no session', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(USERS.user);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText(/invalid credentials/i);
    await expect(page).toHaveURL(/\/login$/);
  });

  test('an end user cannot open the agent workspace', async ({ page }) => {
    await loginAs(page, 'user', '/workspace/incidents');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    await expect(page.getByText(/your role \(END_USER\)/i)).toBeVisible();
  });

  test('an agent cannot open admin pages, an admin can', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/admin/users');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    await page.context().clearCookies();
    await loginAs(page, 'admin', '/workspace/admin/users');
    await expect(page.getByRole('heading', { name: /^Users/ })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'admin@example.test' })).toBeVisible();
  });

  test('signing out ends the session', async ({ page }) => {
    await loginAs(page, 'user', '/portal');
    await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/portal');
    await expect(page).toHaveURL(/\/login$/); // no session cookie any more
  });

  test('a session survives a page reload (silent refresh)', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/incidents');
    await expect(page.getByRole('heading', { name: 'Incidents' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Incidents' })).toBeVisible();
  });
});
