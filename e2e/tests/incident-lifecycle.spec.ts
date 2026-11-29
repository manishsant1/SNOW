import { expect, test } from '@playwright/test';
import { loginAs, switchTo, unique } from '../support/helpers';

// One story, told in order: the requester reports, an agent works and resolves, the requester confirms.
test.describe.serial('incident lifecycle through the UI', () => {
  const title = unique('printer');
  let number = '';

  test('an end user reports an incident in the portal', async ({ page }) => {
    await loginAs(page, 'user', '/portal');
    await page.getByRole('link', { name: /Report an issue/ }).click();
    await page.getByLabel(/What is the problem/).fill(title);
    await page.getByLabel('Tell us more').fill('It jams on every second page.');
    await page.getByLabel('Category').selectOption('Other'); // "Other" is not auto-routed, so the Service Desk gets it
    await page.getByRole('button', { name: 'Submit' }).click();

    await expect(page).toHaveURL(/\/portal\/tickets\/INC\d{7}/);
    number = page.url().match(/INC\d{7}/)![0];
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText('New', { exact: true }).first()).toBeVisible();
  });

  test('the incident appears in the agent queue, is worked, and resolved', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/incidents');
    await page.getByLabel('Search', { exact: true }).fill(title);
    const row = page.getByRole('row', { name: new RegExp(number) });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: number }).click();

    await expect(page.getByRole('heading', { name: number })).toBeVisible();
    await page.getByRole('button', { name: 'Start work' }).click();
    await expect(page.getByText('In Progress').first()).toBeVisible();
    await expect(page.getByLabel('Assigned to')).toContainText('Dana Desk'); // picking up assigns the agent

    await page.getByLabel('Work note').fill('Replaced the pick-up roller. Internal only.');
    await page.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(page.getByText('Replaced the pick-up roller. Internal only.')).toBeVisible();
    await expect(page.getByText('work note · internal')).toBeVisible();

    await page.getByRole('button', { name: 'Resolved', exact: true }).click();
    const confirm = page.getByRole('button', { name: 'Confirm' });
    await expect(confirm).toBeDisabled(); // resolution code and notes are mandatory
    await page.getByLabel(/Resolution code/).selectOption('Solved Remotely');
    await page.getByLabel(/Resolution notes/).fill('New roller fitted.');
    await confirm.click();
    await expect(page.getByText('Resolved').first()).toBeVisible();
    await expect(page.getByText(/^Resolution:\s*Solved Remotely/).first()).toBeVisible(); // the details panel (the timeline repeats the code)
  });

  test('the requester sees the resolution, never the internal note, and closes the ticket', async ({ page }) => {
    await loginAs(page, 'user', `/portal/tickets/${number}`);
    await expect(page.getByText('We think this is resolved')).toBeVisible();
    await expect(page.getByText('New roller fitted.')).toBeVisible();
    await expect(page.getByText('Replaced the pick-up roller')).toHaveCount(0); // work notes stay internal
    await page.getByRole('button', { name: 'Yes, close it' }).click();
    await expect(page.getByText('Closed').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Yes, close it' })).toHaveCount(0);
  });

  test('the whole story is in the audit timeline for agents', async ({ page }) => {
    await loginAs(page, 'desk', `/workspace/incidents/${number}`);
    for (const t of ['created this record', 'changed the state']) await expect(page.getByText(t).first()).toBeVisible();
    await expect(page.getByText(/Resolved → |→ Resolved/).first()).toBeVisible();
  });

  test('another end user cannot see the ticket', async ({ page }) => {
    await loginAs(page, 'user', `/portal/tickets/${number}`);
    await page.context().clearCookies();
    const res = await page.request.post('/api/v1/auth/login', { data: { email: 'user2@example.test', password: 'Passw0rd!' } });
    expect(res.ok()).toBeTruthy();
    await page.goto(`/portal/tickets/${number}`);
    await expect(page.getByText(/not found/i)).toBeVisible();
  });
});

test('automation routes a Network incident to the Network Operations queue', async ({ page }) => {
  const title = unique('vpn');
  await loginAs(page, 'user', '/portal/incidents/new');
  await page.getByLabel(/What is the problem/).fill(title);
  await page.getByLabel('Category').selectOption('Network');
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page).toHaveURL(/\/portal\/tickets\/INC/);
  const number = page.url().match(/INC\d{7}/)![0];

  // Routing is done asynchronously by the rules engine, so poll the network agent's queue.
  await switchTo(page, 'net', '/workspace/incidents');
  await page.getByLabel('Search', { exact: true }).fill(title);
  await expect(async () => {
    await page.reload();
    await page.getByLabel('Search', { exact: true }).fill(title);
    await expect(page.getByRole('row', { name: new RegExp(number) })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 40_000, intervals: [2_000] });
  await expect(page.getByRole('row', { name: new RegExp(number) })).toContainText('Network Operations');
});
