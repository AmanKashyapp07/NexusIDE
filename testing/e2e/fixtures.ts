import { test as base, expect } from '@playwright/test';
import { API_URL } from '../test-utils';

type WorkspaceCleanupEntry = { workspaceId: string; token: string };

type NexusFixtures = {
  trackWorkspace: (workspaceId: string, token: string) => void;
};

/**
 * Shared Playwright fixture that guarantees created workspaces are deleted
 * after each test even when assertions fail or time out.
 */
export const test = base.extend<NexusFixtures>({
  trackWorkspace: async ({ request }, use) => {
    const entries: WorkspaceCleanupEntry[] = [];
    await use((workspaceId, token) => {
      if (workspaceId && token) entries.push({ workspaceId, token });
    });

    for (const { workspaceId, token } of entries.reverse()) {
      await request
        .delete(`${API_URL}/workspace/${workspaceId}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        .catch(() => {});
    }
  },
});

export { expect };
