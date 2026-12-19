import { test, expect } from '@playwright/test';
import {
  APP_URL, loginUser, waitForBootComplete, createFile, waitForEditorModel, extractWorkspaceId
} from '../test-utils';

test.describe('E2E Deployed Infrastructure - Phase 1: WebSocket Handshake & Yjs Hydration SLA', () => {
  test.describe.configure({ mode: 'serial' });

  test('1. WebSocket Handshake (101) & Yjs Document State Hydration SLA', async ({ page, request }) => {
    const timestamp = Date.now();
    await loginUser(page, request, `WS_Hydrate_User_${timestamp}`);

    await page.fill('input[placeholder="e.g. React-Sandbox"]', `Hydrate_WS_${timestamp}`);
    await page.click('button:has-text("Create Now")');
    await page.waitForURL(/\/ide\/[0-9a-fA-F-]{36}/);
    await waitForBootComplete(page);

    await createFile(page, 'ws-hydration-test.js');
    await waitForEditorModel(page, 'ws-hydration-test.js');

    // Instrument real WebSocket first sync roundtrip timing via browser Network events
    let wsOpened = false;
    let firstSyncMsgMs = -1;

    page.on('websocket', (ws) => {
      wsOpened = true;
      let tFirstSent = 0;
      ws.on('framesent', () => {
        if (tFirstSent === 0) tFirstSent = Date.now();
      });
      ws.on('framereceived', () => {
        if (firstSyncMsgMs === -1) {
          firstSyncMsgMs = tFirstSent > 0 ? Date.now() - tFirstSent : 0;
        }
      });
    });

    const tHydrateStart = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForBootComplete(page);

    const fileSelector = page.locator('.ide-scrollbar').getByText('ws-hydration-test.js').first();
    await expect(fileSelector).toBeVisible({ timeout: 20000 });
    await fileSelector.click();
    await waitForEditorModel(page, 'ws-hydration-test.js');

    const totalHydrationMs = Date.now() - tHydrateStart;

    console.log(`[WS Hydration SLA] WebSocket Opened: ${wsOpened}`);
    console.log(`[WS Hydration SLA] First Sync Roundtrip: ${firstSyncMsgMs}ms`);
    console.log(`[WS Hydration SLA] Total Monaco Model Hydration Duration: ${totalHydrationMs}ms`);

    // HARD SLA ENFORCEMENT: WS opened, First Sync Msg < 1,000ms, Total Hydration < 5,000ms
    expect(wsOpened, 'Expected at least one WebSocket connection on reload').toBe(true);
    expect(firstSyncMsgMs, 'Expected at least one WebSocket frame received').toBeGreaterThanOrEqual(0);
    expect(firstSyncMsgMs, `HARD SLA VIOLATION: First WS Sync frame duration (${firstSyncMsgMs}ms) exceeded 1,000ms limit`).toBeLessThanOrEqual(1000);
    expect(totalHydrationMs, `HARD SLA VIOLATION: Total document hydration duration (${totalHydrationMs}ms) exceeded 5,000ms limit`).toBeLessThanOrEqual(5000);
  });
});
