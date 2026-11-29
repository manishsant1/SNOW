import { expect, test } from '@playwright/test';
import { loginAs, switchTo } from '../support/helpers';

test.describe.serial('service request: order, approve, fulfil', () => {
  let req = '';

  test('the catalog lists the items and the form is validated', async ({ page }) => {
    await loginAs(page, 'user', '/portal');
    await page.getByRole('link', { name: 'Catalog' }).click();
    await expect(page.getByRole('heading', { name: 'Service catalog' })).toBeVisible();
    for (const item of ['New laptop', 'VPN access', 'New starter onboarding']) await expect(page.getByRole('link', { name: new RegExp(item) })).toBeVisible();

    await page.getByLabel('Search the catalog').fill('vpn');
    await expect(page.getByRole('link', { name: /New laptop/ })).toHaveCount(0);
    await page.getByLabel('Search the catalog').fill('laptop');
    await page.getByRole('link', { name: /New laptop/ }).click();

    await page.getByRole('button', { name: 'Submit request' }).click(); // nothing filled in
    await expect(page.getByText('Please correct the highlighted fields.')).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Required' }).first()).toBeVisible();
  });

  test('conditional fields appear and disappear with the answers', async ({ page }) => {
    await loginAs(page, 'user', '/portal/catalog');
    await page.getByRole('link', { name: /New laptop/ }).click();
    await expect(page.getByLabel(/Docking station type/)).toHaveCount(0);
    await page.getByLabel('I also need a docking station').check();
    await expect(page.getByLabel(/Docking station type/)).toBeVisible();
    await page.getByLabel('I also need a docking station').uncheck();
    await expect(page.getByLabel(/Docking station type/)).toHaveCount(0);
    // the "what happens next" panel tells the requester about the approvals
    await expect(page.getByRole('region', { name: 'What happens next' })).toContainText('Manager approval');
    await expect(page.getByRole('region', { name: 'What happens next' })).toContainText('Security review');
  });

  test('submitting creates a request that waits for the requester\'s manager', async ({ page }) => {
    await loginAs(page, 'user', '/portal/catalog');
    await page.getByRole('link', { name: /New laptop/ }).click();
    await page.getByLabel(/Laptop model/).selectOption('Standard (14")');
    await page.getByLabel(/Business justification/).fill('PW new joiner laptop');
    await page.getByRole('button', { name: 'Submit request' }).click();

    await expect(page).toHaveURL(/\/portal\/requests\/REQ\d{7}/);
    req = page.url().match(/REQ\d{7}/)![0];
    await expect(page.getByRole('heading', { name: /New laptop/ })).toBeVisible();
    await expect(page.getByText('Pending Approval').first()).toBeVisible();
    const approvals = page.getByRole('region', { name: 'Approvals' });
    await expect(approvals).toContainText('Manager approval');
    await expect(approvals).toContainText('Morgan Manager');
  });

  test('the manager approves it from the approvals inbox', async ({ page }) => {
    await loginAs(page, 'manager', '/portal/approvals');
    const card = page.getByRole('listitem').filter({ hasText: req });
    await expect(card).toContainText('Lee Employee');
    await expect(card).toContainText('PW new joiner laptop'); // the approver sees the answers
    await card.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: req })).toHaveCount(0); // gone from "waiting"
  });

  test('fulfillment starts: the requester sees progress, the first step is open', async ({ page }) => {
    await loginAs(page, 'user', `/portal/requests/${req}`);
    await expect(page.getByText('In Progress').first()).toBeVisible();
    const progress = page.getByRole('region', { name: 'Progress' });
    await expect(progress).toContainText('Order Standard (14") for Lee Employee'); // the answers flowed into the task
    await expect(progress.getByText('Open', { exact: true })).toHaveCount(1);
    await expect(progress.getByText('Pending', { exact: true })).toHaveCount(2); // later steps wait
  });

  test('an agent completes the first task and the next step opens', async ({ page }) => {
    await loginAs(page, 'desk', '/workspace/tasks');
    const row = page.getByRole('row').filter({ hasText: req });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: /SCTASK/ }).click();
    await page.getByRole('button', { name: 'Closed Complete' }).click();
    await expect(page.getByText('Closed Complete').first()).toBeVisible();

    await page.goto(`/workspace/requests/${req}`);
    const progress = page.getByRole('region', { name: 'Progress' });
    await expect(progress.getByText('Closed Complete', { exact: true })).toHaveCount(1);
    await expect(progress.getByText('Open', { exact: true })).toHaveCount(1); // stage 2 is now open
  });

  test('a rejection needs a reason and the requester sees it', async ({ page }) => {
    await loginAs(page, 'user', '/portal/catalog');
    await page.getByRole('link', { name: /Software installation/ }).click();
    await page.getByLabel(/^Software/).selectOption('Slack');
    await page.getByLabel(/Why do you need it/).fill('PW chat');
    await page.getByRole('button', { name: 'Submit request' }).click();
    await expect(page).toHaveURL(/\/portal\/requests\/REQ/);
    const rejected = page.url().match(/REQ\d{7}/)![0];

    await switchTo(page, 'manager', '/portal/approvals');
    const card = page.getByRole('listitem').filter({ hasText: rejected });
    await card.getByRole('button', { name: 'Reject' }).click(); // no comment yet
    await expect(page.getByRole('alert')).toContainText(/why you are rejecting/i);
    await card.getByLabel('Comments').fill('No budget this quarter');
    await card.getByRole('button', { name: 'Reject' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: rejected })).toHaveCount(0);

    await switchTo(page, 'user', `/portal/requests/${rejected}`);
    await expect(page.getByText('Rejected').first()).toBeVisible();
    await expect(page.getByText('No budget this quarter')).toBeVisible();
  });

  test('a request without approvals goes straight to fulfillment and can be cancelled', async ({ page }) => {
    await loginAs(page, 'user', '/portal/catalog');
    await page.getByRole('link', { name: /VPN access/ }).click();
    await page.getByLabel(/Device type/).selectOption('Mobile');
    await page.getByRole('button', { name: 'Submit request' }).click();
    await expect(page).toHaveURL(/\/portal\/requests\/REQ/);
    await expect(page.getByText('In Progress').first()).toBeVisible();
    await expect(page.getByText('No approval was needed.')).toBeVisible();

    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Cancel request' }).click();
    await expect(page.getByText('Cancelled').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel request' })).toHaveCount(0);
  });
});
