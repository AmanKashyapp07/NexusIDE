import { test, expect } from '@playwright/test';
import {
  loginUser,
  createTestWorkspace,
  createTestFile,
  typeTextInMonaco,
  waitForBootComplete,
  APP_URL,
  API_URL,
} from '../test-utils';

test.describe('Real Infrastructure & Browser UI Timelapse Suite', () => {
  let workspaceId: string;
  let authToken: string;

  test.beforeEach(async ({ page, request }) => {
    const timestamp = Date.now();
    authToken = await loginUser(page, request, `Timelapse_User_${timestamp}`);
    workspaceId = await createTestWorkspace(page, `Timelapse-RealUI-${timestamp}`);
  });

  test.afterEach(async ({ request }) => {
    if (workspaceId && authToken) {
      await request.delete(`${API_URL}/workspace/${workspaceId}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      }).catch(() => {});
    }
  });

  test('1. opens Timelapse replayer, rewinds clock to 0, steps forward, and closes cleanly', async ({ page }) => {
    await createTestFile(page, 'real_timelapse.js');
    await typeTextInMonaco(page, 'FIRST_LINE\nSECOND_LINE\n');

    const timelapseBtn = page.locator('button:has-text("Timelapse")').first();
    await expect(timelapseBtn).toBeVisible({ timeout: 15000 });
    await timelapseBtn.click();

    const headerBadge = page.locator('span:has-text("CRDT Timelapse")').first();
    await expect(headerBadge).toBeVisible({ timeout: 15000 });

    const scrubber = page.locator('.timelapse-scrubber').first();
    await expect(scrubber).toBeVisible();

    const rewindBtn = page.locator('button[title*="Back to start"]').first();
    await expect(rewindBtn).toBeVisible();
    await rewindBtn.click();

    const clockDisplay = scrubber.locator('..').locator('..').locator('div.font-mono').first();
    await expect(clockDisplay).toContainText('0');

    const stepForwardBtn = page.locator('button[title*="Step forward"]').first();
    await expect(stepForwardBtn).toBeVisible();
    await stepForwardBtn.click();
    await expect(clockDisplay).not.toHaveText(/^0\b/);

    await scrubber.fill('0');
    await scrubber.dispatchEvent('change');
    await expect(clockDisplay).toContainText('0');

    const closeBtn = page.locator('button[title="Close timelapse"]').first();
    await closeBtn.click();
    await expect(headerBadge).not.toBeVisible();
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
  });

  test('2. cycles playback speed (1x → 2x → 4x → 0.5x → 1x) and toggles play/pause', async ({ page }) => {
    await createTestFile(page, 'speed_test.js');
    await typeTextInMonaco(page, 'let speed = 1; // A B C');

    const timelapseBtn = page.locator('button:has-text("Timelapse")').first();
    await expect(timelapseBtn).toBeVisible({ timeout: 15000 });
    await timelapseBtn.click();
    await expect(page.locator('span:has-text("CRDT Timelapse")').first()).toBeVisible({ timeout: 15000 });

    const speedBtn = page.locator('button[title="Playback speed"]').first();
    await expect(speedBtn).toHaveText('1x');
    await speedBtn.click();
    await expect(speedBtn).toHaveText('2x');
    await speedBtn.click();
    await expect(speedBtn).toHaveText('4x');
    await speedBtn.click();
    await expect(speedBtn).toHaveText('0.5x');
    await speedBtn.click();
    await expect(speedBtn).toHaveText('1x');

    await page.locator('button[title*="Back to start"]').first().click();
    const playBtn = page.locator('button[title*="Play"]').first();
    await expect(playBtn).toBeVisible();
    await playBtn.click();

    await page.locator('button[title="Close timelapse"]').first().click();
  });

  test('3. switches Timelapse context cleanly across files', async ({ page }) => {
    await createTestFile(page, 'alpha_file.js');
    await typeTextInMonaco(page, 'ALPHA_CODE_BODY');

    await createTestFile(page, 'beta_file.js');
    await typeTextInMonaco(page, 'BETA_CODE_BODY');

    const timelapseBtn = page.locator('button:has-text("Timelapse")').first();
    await expect(timelapseBtn).toBeVisible({ timeout: 15000 });
    await timelapseBtn.click();
    await expect(page.locator('span:has-text("CRDT Timelapse")').first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('span:has-text("beta_file.js")').first()).toBeVisible();

    await page.locator('button[title="Close timelapse"]').first().click();
    await page.locator('.ide-scrollbar div:has-text("alpha_file.js")').first().click();

    await expect(timelapseBtn).toBeVisible({ timeout: 15000 });
    await timelapseBtn.click();
    await expect(page.locator('span:has-text("alpha_file.js")').first()).toBeVisible();

    await page.locator('button[title="Close timelapse"]').first().click();
  });

  test('4. opens Timelapse after real multi-user collaboration', async ({ browser, page, request }) => {
    const timestamp = Date.now();
    const bobUsername = `Bob_Timelapse_${timestamp}`;
    await createTestFile(page, 'collab_ui.js');
    await typeTextInMonaco(page, 'const author = "Alice";\n');

    const bobContext = await browser.newContext();
    try {
      const bobPage = await bobContext.newPage();
      // Authenticate Bob FIRST so his user record exists before inviting him
      await loginUser(bobPage, request, bobUsername);

      const inviteRes = await request.post(`${API_URL}/workspace/${workspaceId}/collaborators`, {
        headers: { Authorization: `Bearer ${authToken}` },
        data: { usernameOrEmail: bobUsername, role: 'editor' },
      });
      expect(inviteRes.ok(), `Failed to invite ${bobUsername}: ${inviteRes.status()}`).toBe(true);

      await bobPage.goto(`${APP_URL}/${workspaceId}`);
      await waitForBootComplete(bobPage);

      const fileNode = bobPage.locator('.ide-scrollbar').getByText('collab_ui.js').first();
      await expect(fileNode).toBeVisible({ timeout: 15000 });
      await fileNode.click();
      await bobPage.waitForFunction(() => {
        const eds = (window as any).monaco?.editor?.getEditors();
        return eds && eds.length > 0;
      }, { timeout: 15000 });
      await typeTextInMonaco(bobPage, 'const author2 = "Bob";\n');
    } finally {
      await bobContext.close();
    }

    const timelapseBtn = page.locator('button:has-text("Timelapse")').first();
    await expect(timelapseBtn).toBeVisible({ timeout: 15000 });
    await timelapseBtn.click();
    await expect(page.locator('span:has-text("CRDT Timelapse")').first()).toBeVisible({ timeout: 15000 });
    await page.locator('button[title="Close timelapse"]').first().click();
  });
});
