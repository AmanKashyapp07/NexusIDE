import { test, expect } from '@playwright/test';
import {
  APP_URL, API_URL, loginUser, inviteUser, waitForBootComplete,
  createFile, waitForEditorModel, extractWorkspaceId, waitForTerminalText
} from '../test-utils';

test.describe('E2E Deployed Infrastructure - Container Escape & Security Penetration', () => {
  test.describe.configure({ mode: 'serial' });

  test('1. Sandbox Isolation & Container Execution Check', async ({ page, request }) => {
    const timestamp = Date.now();
    await loginUser(page, request, `Pen_Tester_${timestamp}`);

    await page.fill('input[placeholder="e.g. React-Sandbox"]', `Pen_WS_${timestamp}`);
    await page.click('button:has-text("Create Now")');
    await page.waitForURL(/\/ide\/[0-9a-fA-F-]{36}/);
    await waitForBootComplete(page);

    // HARD SLA LIMIT: PTY helper textarea must attach within 15,000ms max
    const terminalTextarea = page.locator('.xterm-helper-textarea');
    await expect(terminalTextarea).toBeAttached({ timeout: 15000 });
    await waitForTerminalText(page, /sandbox:~#|#|\$/, 20000);
    await page.waitForTimeout(1000);

    // Confirm container shell runs inside isolated container filesystem (not host /Users)
    await terminalTextarea.focus();
    await page.keyboard.type('pwd && ls /', { delay: 10 });
    await page.keyboard.press('Enter');
    await waitForTerminalText(page, /workspaces/, 5000);
    await waitForTerminalText(page, /bin/, 5000);

    // Verify cgroup PID limit when ENABLE_DOCKER_CGROUPS=true (Linux/full mode)
    if (process.env.ENABLE_DOCKER_CGROUPS === 'true') {
      await page.keyboard.type('cat /sys/fs/cgroup/pids.max || cat /sys/fs/cgroup/pids/pids.max', { delay: 10 });
      await page.keyboard.press('Enter');
      await waitForTerminalText(page, /500/, 3000);
    }
  });

  test('2. Storage RBAC & REST Path Traversal Denial (Viewer Role)', async ({ page, context, request }) => {
    const ownerPage = page;
    const viewerContext = await context.browser()!.newContext();
    try {
      const viewerPage = await viewerContext.newPage();
      const timestamp = Date.now();

      const ownerToken = await loginUser(ownerPage, request, `Owner_Sec_${timestamp}`);
      const viewerToken = await loginUser(viewerPage, request, `Viewer_Sec_${timestamp}`);

      await ownerPage.fill('input[placeholder="e.g. React-Sandbox"]', `RBAC_Sec_WS_${timestamp}`);
      await ownerPage.click('button:has-text("Create Now")');
      await ownerPage.waitForURL(/\/ide\/[0-9a-fA-F-]{36}/);
      const workspaceId = extractWorkspaceId(ownerPage.url());

      await waitForBootComplete(ownerPage);
      await inviteUser(ownerPage, `Viewer_Sec_${timestamp}`, 'viewer');

      await viewerPage.goto(`${APP_URL}/${workspaceId}`, { waitUntil: 'domcontentloaded' });
      await waitForBootComplete(viewerPage);

      // Verify Viewer cannot see 'New File' creation controls
      const newFileBtn = viewerPage.locator('button[title="New File"], button:has-text("New File")');
      await expect(newFileBtn).toBeHidden({ timeout: 5000 });

      // HARD SLA LIMIT: REST path traversal / Viewer write denial must respond within 1,000ms
      // NOTE: Route is singular /workspace/ (not /workspaces/) so we assert real 403/400, NOT 404.
      const tReqStart = Date.now();
      const traversalRes = await viewerPage.request.post(`${API_URL}/workspace/${workspaceId}/files`, {
        headers: { Authorization: `Bearer ${viewerToken}` },
        data: { name: '../../etc/passwd', type: 'file', content: 'malicious payload' },
      });
      const tReqDuration = Date.now() - tReqStart;

      // Expect explicit authorization/validation denial (400 or 403), never 404 or 2xx
      expect([400, 403], `Expected 400/403 denial from /workspace/:id/files, got ${traversalRes.status()}`).toContain(traversalRes.status());
      expect(tReqDuration, `HARD RESPONSE TIME SLA: Denial response time (${tReqDuration}ms) exceeded 1,000ms hard ceiling`).toBeLessThanOrEqual(1000);

    } finally {
      await viewerContext.close();
    }
  });

  test('3. Unauthenticated WebSocket Upgrade Rejection', async ({ page, request }) => {
    const timestamp = Date.now();
    await loginUser(page, request, `WS_Auth_${timestamp}`);

    await page.fill('input[placeholder="e.g. React-Sandbox"]', `WS_Auth_${timestamp}`);
    await page.click('button:has-text("Create Now")');
    await page.waitForURL(/\/ide\/[0-9a-fA-F-]{36}/);
    const workspaceId = extractWorkspaceId(page.url());
    const wsBase = API_URL.replace(/^http/, 'ws').replace(/\/api$/, '');

    // Attempt raw WebSocket terminal connection with an invalid token — must close with auth error
    const closeCode = await page.evaluate(async (targetUrl) => {
      return new Promise<number>((resolve) => {
        const ws = new WebSocket(targetUrl);
        const timer = setTimeout(() => { ws.close(); resolve(-1); }, 5000);
        ws.onclose = (ev) => { clearTimeout(timer); resolve(ev.code); };
        ws.onerror = () => { /* onclose fires next */ };
      });
    }, `${wsBase}/terminal/${workspaceId}?token=invalid.jwt.token`);

    expect([4401, 1006, 1008]).toContain(closeCode);
  });
});
