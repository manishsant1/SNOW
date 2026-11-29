import AxeBuilder from '@axe-core/playwright';
import { PrismaClient } from '@prisma/client';
import { expect, Page, test } from '@playwright/test';
import { totp } from '../../apps/api/src/auth/totp'; // the same TOTP maths as the server, to play the part of the authenticator app
import { PASSWORD } from '../support/helpers';

// Needs direct database access (to skip the 30-second wait between codes) so it only runs against a local/CI database.
test.skip(!process.env.DATABASE_URL || !!process.env.BASE_URL, 'needs a database the test can reach');

const prisma = new PrismaClient();
const email = `pw-mfa-${Date.now().toString(36)}@example.test`;
const USER_PW = 'Str0ng-test-pass!';
let userId = '';
let secret = '';
let recoveryCodes: string[] = [];

/** A valid code that was not used yet. In real life you would wait for the next 30-second step. */
async function freshCode() {
  await prisma.user.update({ where: { id: userId }, data: { mfaLastStep: null } });
  return totp(secret, Date.now());
}
async function a11y(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label}: ${bad.map((v) => `${v.id} ${v.nodes[0]?.target.join(' ')}`).join('; ')}`).toEqual([]);
}
async function signInForm(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(USER_PW);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test.describe.serial('two-step verification', () => {
  test.beforeAll(async ({ playwright, baseURL }) => {
    const api = await playwright.request.newContext({ baseURL });
    const admin = (await (await api.post('/api/v1/auth/login', { data: { email: 'admin@example.test', password: PASSWORD } })).json()).accessToken;
    const r = await api.post('/api/v1/users', { headers: { Authorization: `Bearer ${admin}` }, data: { email, name: 'PW MFA Tester', password: USER_PW, role: 'END_USER' } });
    expect(r.ok()).toBeTruthy();
    userId = (await r.json()).id;
    await api.dispose();
  });
  test.afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: 'pw-mfa-' } } });
    await prisma.$disconnect();
  });

  test('turn it on: scan the QR code, confirm a code, save the recovery codes', async ({ page }) => {
    await signInForm(page);
    await expect(page).toHaveURL(/\/portal$/);
    await page.getByRole('link', { name: 'Security' }).click();
    await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
    await expect(page.getByText('Off', { exact: true })).toBeVisible();
    await a11y(page, 'security (off)');

    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
    secret = ((await page.getByLabel('Setup key').textContent()) ?? '').replace(/\s/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await a11y(page, 'enrolment');

    await page.getByLabel('6-digit code').fill('000000'); // wrong first
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByRole('alert')).toContainText(/not correct/i);

    await page.getByLabel('6-digit code').fill(totp(secret, Date.now()));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
    recoveryCodes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allTextContents();
    expect(recoveryCodes).toHaveLength(10);
    await a11y(page, 'recovery codes');

    const next = page.getByRole('button', { name: 'Continue' });
    await expect(next).toBeDisabled(); // must confirm they were saved
    await page.getByLabel(/I have saved these codes/).check();
    await next.click();
    await expect(page.getByText('On', { exact: true })).toBeVisible();
    await expect(page.getByText(/Recovery codes left:/)).toContainText('10');
  });

  test('signing in now needs the code, and a wrong or reused code is refused', async ({ page }) => {
    await signInForm(page);
    await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
    await expect(page).toHaveURL(/\/login/); // no session yet
    await a11y(page, 'code step');

    await page.getByLabel('Authentication code').fill('123456');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByRole('alert')).toContainText(/not correct/i);
    await expect(page).toHaveURL(/\/login/);

    const code = await freshCode();
    await page.getByLabel('Authentication code').fill(code);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page).toHaveURL(/\/portal$/);

    // the same code cannot sign in a second time
    await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
    await signInForm(page);
    await page.getByLabel('Authentication code').fill(code);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByRole('alert')).toContainText(/already used|not correct/i);
  });

  test('a recovery code works once', async ({ page }) => {
    await signInForm(page);
    await page.getByRole('button', { name: 'Use a recovery code' }).click();
    await page.getByLabel('Recovery code').fill(recoveryCodes[0]);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page).toHaveURL(/\/portal$/);
    await page.goto('/portal/security');
    await expect(page.getByText(/Recovery codes left:/)).toContainText('9');

    await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
    await signInForm(page);
    await page.getByRole('button', { name: 'Use a recovery code' }).click();
    await page.getByLabel('Recovery code').fill(recoveryCodes[0]);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByRole('alert')).toContainText(/not correct|already used/i);
  });

  test('five wrong codes lock the second step for a while', async ({ page }) => {
    await prisma.user.update({ where: { id: userId }, data: { mfaFailures: 0, mfaLockedUntil: null } });
    await signInForm(page);
    for (let i = 0; i < 5; i++) {
      await page.getByLabel('Authentication code').fill('000000');
      await page.getByRole('button', { name: 'Verify' }).click();
      await expect(page.getByRole('alert')).toBeVisible();
    }
    await page.getByLabel('Authentication code').fill(await freshCode()); // even the right code is refused now
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByRole('alert')).toContainText(/too many incorrect codes/i);
    await prisma.user.update({ where: { id: userId }, data: { mfaFailures: 0, mfaLockedUntil: null } });
  });

  test('turning it off needs the password and a code, and sign-in goes back to password only', async ({ page }) => {
    await signInForm(page);
    await page.getByLabel('Authentication code').fill(await freshCode());
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page).toHaveURL(/\/portal$/);
    await page.goto('/portal/security');
    await page.getByRole('button', { name: 'Turn off', exact: true }).click();
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill('wrong-password');
    await page.getByLabel('Code from your authenticator app').fill(await freshCode());
    await page.getByRole('button', { name: 'Turn off', exact: true }).last().click();
    await expect(page.getByRole('alert')).toContainText(/password is not correct/i);

    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(USER_PW);
    await page.getByLabel('Code from your authenticator app').fill(await freshCode());
    await page.getByRole('button', { name: 'Turn off', exact: true }).last().click();
    await expect(page.getByText('Off', { exact: true })).toBeVisible();

    await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
    await signInForm(page);
    await expect(page).toHaveURL(/\/portal$/); // straight in
  });
});
