import { expect, test } from '@playwright/test';
import { loginAs, unique } from '../support/helpers';

test.describe('administration', () => {
  test('a manager can read the automation rules but not change them', async ({ page }) => {
    await loginAs(page, 'manager', '/workspace/admin/rules');
    await expect(page.getByRole('heading', { name: 'Automation rules' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Route Network incidents/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New rule' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  });

  test('an admin can open a rule, see its conditions and test it against a ticket', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/rules');
    await expect(page.getByRole('button', { name: 'New rule' })).toBeVisible();
    await page.getByRole('row', { name: /Route Network incidents/ }).getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByRole('heading', { name: 'Edit rule' })).toBeVisible();
    await expect(page.getByLabel('Field').first()).toHaveValue('category');
    await page.getByLabel('Incident number').fill('INC0000001');
    await page.getByRole('button', { name: 'Check conditions' }).click();
    await expect(page.getByRole('status')).toContainText(/INC0000001 (does not match|matches)/);
  });

  test('SLA definitions are listed with their business-hours schedule', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/admin/sla');
    await expect(page.getByRole('heading', { name: 'Service level agreements' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'P1 Resolution (4h)', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Business hours' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0); // agents cannot edit
  });

  test('the catalog editor previews the form live', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/catalog');
    await page.getByRole('row', { name: /New laptop/ }).getByRole('button', { name: 'Edit' }).click();
    const preview = page.getByRole('region', { name: 'Preview' });
    await expect(preview).toContainText('Laptop model');
    await page.getByRole('button', { name: '+ Add field' }).click();
    await page.getByLabel('Label').last().fill('Cost centre');
    await expect(preview).toContainText('Cost centre'); // reflected immediately; nothing is saved
  });

  test('the catalog editor refuses an invalid item with readable reasons', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/catalog');
    await page.getByRole('button', { name: 'New item' }).click();
    await page.getByLabel('Name', { exact: true }).fill(unique('bad item'));
    await page.getByLabel('Short description').fill('Temporary');
    await page.getByRole('button', { name: '+ Add approval step' }).click();
    await page.getByLabel('Step name').fill('Ghost');
    await page.getByLabel('Approver type').selectOption('group'); // no group chosen
    await page.getByRole('button', { name: 'Save item' }).click();
    await expect(page.getByRole('alert')).toContainText(/group/i);
  });

  test('email notifications are visible in the stub outbox', async ({ page }) => {
    await loginAs(page, 'admin', '/workspace/admin/notifications');
    await page.getByRole('tab', { name: /Email outbox/ }).click();
    await expect(page.getByText(/Emails are not actually sent/)).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Subject' })).toBeVisible();
  });
});

test.describe('experience: theme, keyboard, notifications, saved views', () => {
  test('dark mode toggles and is remembered across reloads', async ({ page }) => {
    await loginAs(page, 'user', '/portal');
    const html = page.locator('html');
    const startedDark = (await html.getAttribute('class'))?.includes('dark');
    await page.getByRole('button', { name: /Switch to (dark|light) mode/ }).click();
    await expect(html).toHaveClass(startedDark ? /^((?!dark).)*$/ : /dark/);
    await page.reload();
    await expect(html).toHaveClass(startedDark ? /^((?!dark).)*$/ : /dark/); // persisted
    await page.getByRole('button', { name: /Switch to (dark|light) mode/ }).click();
    await expect(html).toHaveClass(startedDark ? /dark/ : /^((?!dark).)*$/);
  });

  test('the agent list is operable from the keyboard', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/incidents');
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect(page.locator('tr[aria-selected="true"]')).toHaveCount(1); // first row starts selected
    await page.keyboard.press('j');
    await expect(page.getByRole('row').nth(2)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('k');
    await expect(page.getByRole('row').nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('x'); // tick for bulk actions
    await expect(page.getByRole('region', { name: 'Bulk actions' })).toContainText('1 selected');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'Bulk actions' })).toHaveCount(0);

    await page.keyboard.press('/');
    await expect(page.getByLabel('Search', { exact: true })).toBeFocused();
    await page.getByLabel('Search', { exact: true }).blur();
    await page.keyboard.press('Enter'); // opens the selected ticket
    await expect(page).toHaveURL(/\/workspace\/incidents\/INC\d{7}/);
  });

  test('filters live in the URL and a view can be saved and removed', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/incidents');
    await page.getByLabel('Priority').selectOption('1,2');
    await expect(page).toHaveURL(/priority=1%2C2|priority=1,2/);
    await page.reload();
    await expect(page.getByLabel('Priority')).toHaveValue('1,2'); // survives reload

    const name = unique('view');
    page.once('dialog', (d) => d.accept(name));
    await page.getByRole('button', { name: 'Save view' }).click();
    const chip = page.getByRole('button', { name, exact: true });
    await expect(chip).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: `Delete view ${name}` }).click();
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  });

  test('creating an incident puts a notification in the bell', async ({ page }) => {
    await loginAs(page, 'user', '/portal/incidents/new');
    await page.getByLabel(/What is the problem/).fill(unique('bell'));
    await page.getByLabel('Category').selectOption('Other');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page).toHaveURL(/\/portal\/tickets\/INC/);
    const bell = page.getByRole('button', { name: /^Notifications/ });
    await expect(async () => {
      await page.reload();
      await expect(bell).toHaveAccessibleName(/unread/, { timeout: 3_000 });
    }).toPass({ timeout: 40_000, intervals: [2_000] });
    await bell.click();
    await expect(page.getByRole('region', { name: 'Notifications' })).toContainText(/received/i);
  });
});
