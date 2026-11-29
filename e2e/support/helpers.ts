import { expect, Page } from '@playwright/test';

export const PASSWORD = 'Passw0rd!';
export const USERS = {
  user: 'user3@example.test', // Lee Employee: reserved for UI tests (manager: Morgan Manager)
  desk: 'agent.desk@example.test',
  net: 'agent.net@example.test',
  manager: 'manager@example.test',
  admin: 'admin@example.test',
} as const;
export type Who = keyof typeof USERS;

/** Unique, searchable prefix so tests can find (and clean up) what they created. */
export const unique = (label: string) => `PW ${label} ${Date.now().toString(36)}`;

/**
 * Sign in without going through the form. The refresh cookie lands in the browser context and the app
 * restores the session from it on load (as it does after any page refresh). Use the form-based login
 * only in the auth tests.
 */
export async function loginAs(page: Page, who: Who, goTo = '/') {
  const res = await page.request.post('/api/v1/auth/login', { data: { email: USERS[who], password: PASSWORD } });
  expect(res.ok(), `login as ${who}`).toBeTruthy();
  await page.goto(goTo);
}

/** Switch user inside the same test (fresh cookies). */
export async function switchTo(page: Page, who: Who, goTo = '/') {
  await page.context().clearCookies();
  await loginAs(page, who, goTo);
}
