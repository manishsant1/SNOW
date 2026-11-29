import AxeBuilder from '@axe-core/playwright';
import { PrismaClient } from '@prisma/client';
import { expect, Page, test } from '@playwright/test';
import { PASSWORD } from '../support/helpers';

// Creates users and checks the database directly, so it only runs against a local/CI database.
test.skip(!process.env.DATABASE_URL || !!process.env.BASE_URL, 'needs a database the test can reach');

const prisma = new PrismaClient();
const USER_PW = 'Tulips-harbour-bicycle-77';
const NEW_PW = 'Marmalade-lighthouse-canoe-31';
let adminToken = '';

async function createUser(api: import('@playwright/test').APIRequestContext, label: string) {
  const email = `pw-sec-${label}-${Date.now().toString(36)}@example.test`;
  const r = await api.post('/api/v1/users', { headers: { Authorization: `Bearer ${adminToken}` }, data: { email, name: `PW ${label} Tester`, password: USER_PW, role: 'END_USER' } });
  expect(r.ok()).toBeTruthy();
  return { email, id: (await r.json()).id as string };
}
async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}
async function a11y(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label}: ${bad.map((v) => `${v.id} ${v.nodes[0]?.target.join(' ')}`).join('; ')}`).toEqual([]);
}

test.describe('account security screens', () => {
  test.beforeAll(async ({ playwright, baseURL }) => {
    const api = await playwright.request.newContext({ baseURL });
    adminToken = (await (await api.post('/api/v1/auth/login', { data: { email: 'admin@example.test', password: PASSWORD } })).json()).accessToken;
    await api.dispose();
  });
  test.afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: 'pw-sec-' } } });
    await prisma.$disconnect();
  });

  test('changing your password: mistakes are explained, success signs you in with the new one', async ({ page, request }) => {
    const u = await createUser(request, 'change');
    await signIn(page, u.email, USER_PW);
    await expect(page).toHaveURL(/\/portal$/); // wait for the session before navigating on
    await page.goto('/portal/security');
    const form = page.getByRole('form', { name: 'Change password' });

    await form.getByLabel('Current password').fill('not-my-password');
    await form.getByLabel('New password', { exact: true }).fill(NEW_PW);
    await form.getByLabel('Repeat new password').fill(NEW_PW);
    await form.getByRole('button', { name: 'Change password' }).click();
    await expect(form.getByRole('alert')).toContainText(/current password is not correct/i);

    await form.getByLabel('Current password').fill(USER_PW);
    await form.getByLabel('New password', { exact: true }).fill('short');
    await form.getByLabel('Repeat new password').fill('short');
    await form.getByRole('button', { name: 'Change password' }).click();
    await expect(form.getByRole('alert')).toContainText(/at least 12/i);

    await form.getByLabel('New password', { exact: true }).fill(NEW_PW);
    await form.getByLabel('Repeat new password').fill(NEW_PW + 'x');
    await expect(form.getByText('The two passwords do not match.')).toBeVisible();
    await expect(form.getByRole('button', { name: 'Change password' })).toBeDisabled();

    await form.getByLabel('Repeat new password').fill(NEW_PW);
    await form.getByRole('button', { name: 'Change password' }).click();
    await expect(form.getByRole('status')).toContainText(/password changed/i);

    await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
    await signIn(page, u.email, USER_PW);
    await expect(page.getByRole('alert')).toContainText(/invalid credentials/i); // old password is dead
    await page.getByLabel('Password').fill(NEW_PW);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/portal$/);
  });

  test('after an admin reset, the person must choose their own password before seeing anything', async ({ page, request }) => {
    const u = await createUser(request, 'reset');
    const reset = await request.post(`/api/v1/users/${u.id}/password-reset`, { headers: { Authorization: `Bearer ${adminToken}` } });
    const temp = (await reset.json()).temporaryPassword as string;

    await signIn(page, u.email, temp);
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Catalog' })).toHaveCount(0); // no navigation until the change is made
    await a11y(page, 'forced password change');
    await page.goto('/portal/catalog'); // trying to go elsewhere still lands on the same page
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();

    const form = page.getByRole('form', { name: 'Change password' });
    await form.getByLabel('Temporary password').fill(temp);
    await form.getByLabel('New password', { exact: true }).fill(NEW_PW);
    await form.getByLabel('Repeat new password').fill(NEW_PW);
    await form.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByRole('heading', { name: 'Service catalog' })).toBeVisible(); // continues to where they were headed
    await expect(page.getByRole('link', { name: 'Catalog' })).toBeVisible(); // and the navigation is back
  });

  test('signed-in devices: see them and sign the others out', async ({ browser, request }) => {
    const u = await createUser(request, 'devices');
    const laptop = await browser.newContext();
    const phone = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605 Safari/604' });
    const a = await laptop.newPage();
    const b = await phone.newPage();
    await signIn(a, u.email, USER_PW);
    await expect(a).toHaveURL(/\/portal$/);
    await signIn(b, u.email, USER_PW);
    await expect(b).toHaveURL(/\/portal$/);

    await a.goto('/portal/security');
    const devices = a.getByRole('region', { name: 'Signed-in devices' }).or(a.locator('section[aria-labelledby="dev-h"]'));
    await expect(devices.getByText('This device')).toBeVisible();
    await expect(devices.getByText(/iOS/)).toBeVisible(); // the phone
    await a11y(a, 'devices');

    await a.getByRole('button', { name: 'Sign out all other devices' }).click();
    await expect(devices.getByText(/iOS/)).toHaveCount(0);
    await b.reload(); // its refresh token was revoked, so it cannot restore the session
    await expect(b).toHaveURL(/\/login/);
    await laptop.close();
    await phone.close();
  });
});
