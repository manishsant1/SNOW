import AxeBuilder from '@axe-core/playwright';
import { expect, Page, test } from '@playwright/test';
import { loginAs, Who } from '../support/helpers';

/**
 * Accessibility: axe-core (WCAG 2.0/2.1 A + AA) on every main screen, in light and dark mode.
 * Serious and critical violations fail the build. Automated checks catch roughly a third of real
 * accessibility problems, so this is a floor, not a certificate.
 */
type Visit = { name: string; who: Who | null; path: string; before?: (p: Page) => Promise<void> };

const pages: Visit[] = [
  { name: 'login', who: null, path: '/login' },
  { name: 'portal home', who: 'user', path: '/portal' },
  { name: 'portal: report an issue', who: 'user', path: '/portal/incidents/new' },
  { name: 'portal: catalog', who: 'user', path: '/portal/catalog' },
  { name: 'portal: order form', who: 'user', path: '/portal/catalog', before: async (p) => { await p.getByRole('link', { name: /New laptop/ }).click(); await p.getByLabel('I also need a docking station').check(); } },
  { name: 'portal: approvals', who: 'manager', path: '/portal/approvals' },
  { name: 'portal: security settings', who: 'user', path: '/portal/security' },
  { name: 'portal: two-step setup', who: 'user', path: '/portal/security', before: async (p) => { await p.getByRole('button', { name: 'Turn on' }).click(); await p.getByRole('img', { name: /QR code/ }).waitFor(); } },
  { name: 'workspace: incident list', who: 'desk', path: '/workspace/incidents' },
  { name: 'workspace: incident form', who: 'desk', path: '/workspace/incidents', before: async (p) => { await p.getByRole('row').nth(1).getByRole('link').first().click(); await p.getByRole('heading', { name: /^INC/ }).waitFor(); } },
  { name: 'workspace: new incident', who: 'desk', path: '/workspace/incidents/new' },
  { name: 'workspace: requests', who: 'desk', path: '/workspace/requests' },
  { name: 'workspace: tasks', who: 'desk', path: '/workspace/tasks' },
  { name: 'admin: rules', who: 'admin', path: '/workspace/admin/rules' },
  { name: 'admin: rule editor', who: 'admin', path: '/workspace/admin/rules', before: async (p) => { await p.getByRole('button', { name: 'New rule' }).click(); } },
  { name: 'admin: SLAs', who: 'admin', path: '/workspace/admin/sla' },
  { name: 'admin: notifications', who: 'admin', path: '/workspace/admin/notifications' },
  { name: 'admin: catalog list', who: 'admin', path: '/workspace/admin/catalog' },
  { name: 'admin: catalog editor', who: 'admin', path: '/workspace/admin/catalog', before: async (p) => { await p.getByRole('row', { name: /New laptop/ }).getByRole('button', { name: 'Edit' }).click(); await p.getByRole('region', { name: 'Preview' }).waitFor(); } },
  { name: 'admin: users', who: 'admin', path: '/workspace/admin/users' },
  { name: 'admin: add a person', who: 'admin', path: '/workspace/admin/users', before: async (p) => { await p.getByRole('button', { name: 'Add a person' }).click(); } },
];

for (const theme of ['light', 'dark'] as const) {
  test.describe(`accessibility (${theme} mode)`, () => {
    for (const v of pages) {
      test(v.name, async ({ page }) => {
        await page.addInitScript((t) => { try { localStorage.setItem('theme', t); } catch { /* ignore */ } }, theme);
        if (v.who) await loginAs(page, v.who, v.path);
        else await page.goto(v.path);
        await page.waitForLoadState('networkidle');
        await v.before?.(page);
        await page.waitForLoadState('networkidle');
        expect(await page.locator('html').getAttribute('class') ?? '').toContain(theme === 'dark' ? 'dark' : '');

        const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        const bad = results.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical');
        const report = bad.map((x) => `[${x.impact}] ${x.id}: ${x.help} (${x.nodes.length}x) e.g. ${x.nodes[0]?.target.join(' ')}`).join('\n');
        expect(bad, `\n${report}\n`).toEqual([]);
      });
    }
  });
}
