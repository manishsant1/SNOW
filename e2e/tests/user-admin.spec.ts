import AxeBuilder from '@axe-core/playwright';
import { PrismaClient } from '@prisma/client';
import { expect, Page, test } from '@playwright/test';
import { loginAs } from '../support/helpers';

// Creates users and checks the database directly, so it only runs against a local/CI database.
test.skip(!process.env.DATABASE_URL || !!process.env.BASE_URL, 'needs a database the test can reach');

const prisma = new PrismaClient();
const stamp = Date.now().toString(36);
const NEW_PW = 'Marmalade-lighthouse-canoe-31';
const mail = (n: string) => `pw-adm-${n}-${stamp}@example.test`;

async function a11y(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label}: ${bad.map((v) => `${v.id} ${v.nodes[0]?.target.join(' ')}`).join('; ')}`).toEqual([]);
}

test.describe.serial('administrators add and manage people', () => {
  let temp = '';
  test.afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: 'pw-adm-' } } });
    await prisma.$disconnect();
  });

  test('add a person: a temporary password appears once, and they must choose their own', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/users');
    await expect(page.getByRole('heading', { name: /^Users/ })).toBeVisible();
    await expect(page.getByText('Nobody can register themselves')).toBeVisible();
    await a11y(page, 'users list');

    await page.getByRole('button', { name: 'Add a person' }).click();
    const form = page.getByRole('form', { name: 'Add a user' });
    await a11y(page, 'add person form');
    await form.getByLabel('Full name').fill('PW Training Mate');
    await form.getByLabel('Email address').fill(mail('one'));
    await form.getByLabel('Role').selectOption('END_USER');
    await form.getByRole('button', { name: 'Add person' }).click();

    const creds = page.getByRole('region', { name: 'Temporary passwords' });
    await expect(creds).toContainText(mail('one'));
    temp = (await creds.locator('code').first().textContent()) ?? '';
    expect(temp).toHaveLength(20);
    await a11y(page, 'temporary password panel');
    await creds.getByRole('button', { name: 'I have passed them on' }).click();
    await expect(creds).toHaveCount(0); // gone: it is never shown again
    await expect(page.getByRole('row', { name: new RegExp(mail('one')) })).toContainText('Must set password');

    // the new person signs in with it and is made to choose their own
    await page.context().clearCookies();
    await page.goto('/login');
    await page.getByLabel('Email').fill(mail('one'));
    await page.getByLabel('Password').fill(temp);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    const pw = page.getByRole('form', { name: 'Change password' });
    await pw.getByLabel('Temporary password').fill(temp);
    await pw.getByLabel('New password', { exact: true }).fill(NEW_PW);
    await pw.getByLabel('Repeat new password').fill(NEW_PW);
    await pw.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByRole('heading', { name: /how can we help/i })).toBeVisible();
  });

  test('adding the same email again is refused with a clear message', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/users');
    await page.getByRole('button', { name: 'Add a person' }).click();
    const form = page.getByRole('form', { name: 'Add a user' });
    await form.getByLabel('Full name').fill('Duplicate');
    await form.getByLabel('Email address').fill(mail('one').toUpperCase());
    await form.getByRole('button', { name: 'Add person' }).click();
    await expect(form.getByRole('alert')).toContainText(/already exists/i);
  });

  test('add several: paste a class list, good rows are added, bad rows are explained', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/users');
    await page.getByRole('button', { name: 'Add several' }).click();
    const form = page.getByRole('form', { name: 'Add several users' });
    await a11y(page, 'add several form');
    await form.getByLabel(/One person per line/).fill(`email, name\n${mail('a')}, Anita Rao\n${mail('b')}, Ben Cole\nnot-an-email, Broken Row\n${mail('one')}, Already Here`);
    await expect(form.getByText('4 people ready to add')).toBeVisible(); // the header line is ignored
    await form.getByRole('button', { name: /^Add 4 people$/ }).click();

    await expect(form.getByRole('status')).toContainText('2');
    await expect(form.getByRole('status')).toContainText(/need attention/);
    await expect(form.getByText(/Line 3 \(not-an-email\).*valid email/)).toBeVisible();
    await expect(form.getByText(/Line 4 .*already exists/)).toBeVisible();

    const creds = page.getByRole('region', { name: 'Temporary passwords' });
    await expect(creds.getByRole('row')).toHaveCount(3); // header + 2 people
    await expect(creds).toContainText(mail('a'));
    await expect(creds.getByRole('button', { name: 'Download CSV' })).toBeVisible();
    await creds.getByRole('button', { name: 'I have passed them on' }).click();
  });

  test('edit: change a role and groups, and deactivate', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/users');
    await page.getByLabel('Search users').fill(mail('a'));
    const row = page.getByRole('row', { name: new RegExp(mail('a')) });
    await row.getByRole('button', { name: /Edit/ }).click();
    const editor = page.getByRole('form', { name: /^Edit Anita Rao/ });
    await a11y(page, 'user editor');
    await editor.getByLabel('Role').selectOption('AGENT');
    await editor.getByLabel('Service Desk').check();
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(row).toContainText('Agent');
    await expect(row).toContainText('Service Desk');

    await row.getByRole('button', { name: /Edit/ }).click();
    await editor.getByLabel('Can sign in').uncheck();
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(row).toContainText('Deactivated');
  });

  test('administrators cannot demote or deactivate themselves from the editor', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/users');
    await page.getByLabel('Search users').fill('admin@example.test');
    const row = page.getByRole('row', { name: /admin@example.test/ });
    await expect(row).toContainText('(you)');
    await row.getByRole('button', { name: /Edit/ }).click();
    const editor = page.getByRole('form', { name: /^Edit Alex Admin/ });
    await expect(editor.getByLabel('Role')).toBeDisabled();
    await expect(editor.getByLabel('Can sign in')).toBeDisabled();
  });

  test('a person who is not an administrator never sees these screens', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/admin/users');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add a person' })).toHaveCount(0);
  });
});
