import { test, expect } from '@playwright/test';
import { APP_URL, loginUser } from '../test-utils';
import { attachZeroErrorGuard, formatZeroErrorFailures } from './zero-error-fixture';

const VIEWPORTS = [
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
] as const;

test.describe('Accessibility, Responsive Layout & Zero-Error Guard', () => {
  test('login page passes layout, heading, accessible controls, and zero-error checks', async ({ page }) => {
    const report = attachZeroErrorGuard(page);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.goto(`${APP_URL}/login`, { waitUntil: 'networkidle' });

      const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(hasOverflow, `Horizontal overflow at ${vp.width}x${vp.height}`).toBe(false);

      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByLabel('Username')).toBeVisible();
      await expect(page.getByLabel('Password')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Enter Demo Workspace' })).toBeVisible();
    }

    expect(formatZeroErrorFailures(report)).toEqual([]);
  });

  test('dashboard guard redirects logged-out user and passes responsive/a11y checks', async ({ page, request }) => {
    const report = attachZeroErrorGuard(page);

    // Auth guard: direct /dashboard while logged out must redirect to /login
    await page.goto(`${APP_URL}/dashboard`, { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(/\/ide\/login/);

    // Unknown route must not crash or render ErrorBoundary
    await page.goto(`${APP_URL}/does-not-exist-route`, { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(/\/ide\/login/);
    await expect(page.locator('body')).not.toContainText('Something went wrong');

    await loginUser(page, request, `A11y_User_${Date.now()}`);

    const lsKeys = await page.evaluate(() => Object.keys(localStorage));
    expect(lsKeys).toContain('nexus_ide_token');
    expect(lsKeys).not.toContain('token');

    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);

      const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(hasOverflow, `Dashboard overflow at ${vp.width}x${vp.height}`).toBe(false);

      // Every visible button must have accessible text or aria-label/title
      const unlabeledButtons = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('button'))
          .filter((btn) => {
            const rect = btn.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .filter((btn) => {
            const label = (
              btn.textContent?.trim() ||
              btn.getAttribute('aria-label')?.trim() ||
              btn.getAttribute('title')?.trim() ||
              ''
            );
            return label.length === 0;
          })
          .length;
      });
      expect(unlabeledButtons, `Unlabeled visible buttons at ${vp.width}x${vp.height}`).toBe(0);
    }

    expect(formatZeroErrorFailures(report)).toEqual([]);
  });
});
