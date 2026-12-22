/**
 * Purpose: Workspace-specific Docker container allocator, reference counter, and auto-cleanup manager.
 * High-Level Architecture: Pops pre-warmed containers from `WarmPoolManager`, populates container workspace disk paths with PostgreSQL state, and manages reference-counted teardown with delayed grace periods.
 * Primary Trade-offs: Holding containers during a 5-minute disconnect grace period avoids costly re-provisioning when users refresh browser tabs.
 * Complexity: O(1) container lookup and reference-counted allocation.
 */

import Docker from 'dockerode';
import { warmPoolManager, WORKSPACE_DATA_DIR } from './pool.js';
import { getPool } from '../db.js';
import { existsSync, mkdirSync } from 'fs';
import * as path from 'path';
import type { WorkspaceContainerRef } from '../types/sandbox.types.js';
import { featureFlags } from '../config/featureFlags.js';
import { SANDBOX_CONSTANTS } from '../config/constants.js';
import { logCatch, logDebug, logError, logInfo } from '../services/logger.service.js';
import {
   populateContainerWorkspace,
   runContainerSetupScripts,
   FileRecord
} from './containerLifecycle.service.js';

export type { WorkspaceContainerRef } from '../types/sandbox.types.js';

// =============================================================================
// CONTAINER TRACKING REGISTRY
// =============================================================================

// INTENT: In-memory registry storing active container references by `workspaceId`.
// WHY: 1 shared container per workspace serves all collaborators with reference-counted lifecycle tracking.
const activeWorkspaceContainers = new Map<string, WorkspaceContainerRef>();

export function getMaxActiveContainers(): number {
   const configured = Number(process.env.MAX_ACTIVE_CONTAINERS);
   if (Number.isFinite(configured) && configured >= 1) {
      return Math.floor(configured);
   }
   return featureFlags.isDemoLight ? 5 : 20;
}

/**
 * Evicts the oldest idle (refCount <= 0 or paused) container if active capacity is reached.
 * Returns true if capacity is available (or freed), false if all active slots are busy.
 */
async function ensureContainerCapacity(): Promise<boolean> {
   const maxContainers = getMaxActiveContainers();
   if (activeWorkspaceContainers.size < maxContainers) {
      return true;
   }

   let lruKey: string | null = null;
   let lruTimestamp = Infinity;
   for (const [k, ref] of activeWorkspaceContainers.entries()) {
      if ((ref.refCount <= 0 || ref.isPaused) && (ref.lastActivityMs ?? 0) < lruTimestamp) {
         lruTimestamp = ref.lastActivityMs ?? 0;
         lruKey = k;
      }
   }

   if (!lruKey) {
      return false;
   }

   const victim = activeWorkspaceContainers.get(lruKey);
   if (victim) {
      if (victim.cleanupTimeout) clearTimeout(victim.cleanupTimeout);
      activeWorkspaceContainers.delete(lruKey);
      await victim.container.remove({ force: true }).catch(logCatch('[WorkspaceContainer] LRU evict remove skipped:'));
      warmPoolManager.releaseTerminalContainer();
      logInfo('[WorkspaceContainer]', `Evicted idle LRU container for workspace ${lruKey} (cap=${maxContainers})`);
   }
   return true;
}

// =============================================================================
// CONTAINER ALLOCATION & LIFECYCLE MANAGEMENT
// =============================================================================

// INTENT: Retrieve an existing container instance or claim a pre-warmed container from the warm pool.
// WHY: 1 shared container per workspaceId reduces RAM by 90% while serving multi-user PTY exec sessions.
// INTERVIEW NOTES: Multi-tenant container pooling drastically cuts warm-up overhead from ~3.5s to sub-100ms.
export async function getOrCreateWorkspaceContainer(userId: string, workspaceId: string): Promise<Docker.Container> {
   const key = workspaceId;
   const existingRef = activeWorkspaceContainers.get(key);
   
   if (existingRef) {
      if (existingRef.cleanupTimeout) {
         clearTimeout(existingRef.cleanupTimeout);
         existingRef.cleanupTimeout = null;
      }
      if (existingRef.isPaused) {
         try {
            await existingRef.container.unpause();
            existingRef.isPaused = false;
         } catch (unpauseErr: unknown) {
            logDebug('[WorkspaceContainer]', `Unpause skipped for ${key}:`, unpauseErr instanceof Error ? unpauseErr.message : String(unpauseErr));
         }
      }
      existingRef.refCount++;
      existingRef.lastActivityMs = Date.now();
      return existingRef.container;
   }

   const hasCapacity = await ensureContainerCapacity();
   if (!hasCapacity) {
      throw new Error(`Sandbox capacity reached (MAX_ACTIVE_CONTAINERS=${getMaxActiveContainers()}); close an unused workspace and retry.`);
   }

   const { container, id, hostPort } = await warmPoolManager.popTerminalContainer();

   const wsHostDir = path.join(WORKSPACE_DATA_DIR, workspaceId);
   if (!existsSync(wsHostDir)) mkdirSync(wsHostDir, { recursive: true });

   const filesRes = await getPool().query<FileRecord>(
      `WITH RECURSIVE file_path_cte AS (
         SELECT id, parent_id, name, type, content, name::text as path FROM files WHERE workspace_id = $1 AND parent_id IS NULL
         UNION ALL
         SELECT f.id, f.parent_id, f.name, f.type, f.content, (cte.path || '/' || f.name)::text as path
         FROM files f INNER JOIN file_path_cte cte ON f.parent_id = cte.id WHERE f.workspace_id = $1
      ) SELECT type, content, path FROM file_path_cte;`,
      [workspaceId]
   );

   const wsContainerPath = `/workspaces/${workspaceId}`;
   
   await populateContainerWorkspace(wsHostDir, filesRes.rows);

   try {
      await runContainerSetupScripts(container, wsContainerPath);
   } catch (err) {
      logError('[WorkspaceContainer]', `Setup failed for ${key}:`, err);
   }

   let containerIP: string | undefined;
   try {
      const info = await container.inspect();
      const netSettings = info.NetworkSettings as { IPAddress?: string; Networks?: Record<string, { IPAddress?: string }> } | undefined;
      containerIP = netSettings?.IPAddress || netSettings?.Networks?.bridge?.IPAddress || undefined;
   } catch (inspectErr: unknown) {
      logDebug('[WorkspaceContainer]', `Container inspect skipped for ${key}:`, inspectErr instanceof Error ? inspectErr.message : String(inspectErr));
   }

   activeWorkspaceContainers.set(key, { container, id, refCount: 1, hostPort, containerIP, cleanupTimeout: null, lastActivityMs: Date.now() });
   return container;
}

// INTENT: Decrement container subscriber count and schedule delayed container teardown when count reaches zero.
// WHY: 5-minute grace period prevents tab reloads from triggering container destroy + rebuild cycles.
// EDGE CASE: If a client reconnects before the timer expires, the timeout is cleared and container is re-used.
export async function releaseWorkspaceContainer(userId: string, workspaceId: string): Promise<void> {
   const key = workspaceId;
   const ref = activeWorkspaceContainers.get(key);
   if (!ref) return;

   ref.refCount = Math.max(0, ref.refCount - 1);

   if (ref.refCount <= 0) {
      if (ref.cleanupTimeout) {
         clearTimeout(ref.cleanupTimeout);
      }
      const gracePeriod = process.env.NODE_ENV === 'test' || process.env.CI
         ? SANDBOX_CONSTANTS.GRACE_PERIOD_TEST_MS
         : SANDBOX_CONSTANTS.GRACE_PERIOD_PROD_MS;
      ref.cleanupTimeout = setTimeout(async () => {
         const currentRef = activeWorkspaceContainers.get(key);
         if (currentRef && currentRef.refCount <= 0) {
            activeWorkspaceContainers.delete(key);
            await currentRef.container.remove({ force: true }).catch(logCatch('[WorkspaceContainer] Grace cleanup remove skipped:'));
            warmPoolManager.releaseTerminalContainer();
         }
      }, gracePeriod);
   }
}

// INTENT: Force teardown of all running containers during server shutdown.
export async function cleanupAllWorkspaceContainers(): Promise<void> {
   for (const [, ref] of activeWorkspaceContainers.entries()) {
      if (ref.cleanupTimeout) {
         clearTimeout(ref.cleanupTimeout);
      }
      await ref.container.remove({ force: true }).catch(logCatch('[WorkspaceContainer] Shutdown remove skipped:'));
   }
   activeWorkspaceContainers.clear();
}

export const getRunningContainer = (userId: string, workspaceId: string): Docker.Container | null => 
   activeWorkspaceContainers.get(workspaceId)?.container || null;

export const getRunningContainerRef = (userId: string, workspaceId: string): WorkspaceContainerRef | null => 
   activeWorkspaceContainers.get(workspaceId) || null;

export const getRunningContainerRefByWorkspaceId = (workspaceId: string): WorkspaceContainerRef | null => 
   activeWorkspaceContainers.get(workspaceId) || null;

export async function getContainerIPByWorkspaceId(workspaceId: string): Promise<string | null> {
   const ref = getRunningContainerRefByWorkspaceId(workspaceId);
   if (!ref) return null;
   try {
      const info = await ref.container.inspect();
      return (info.NetworkSettings as any)?.IPAddress || null;
   } catch {
      return null;
   }
}

export function touchWorkspaceActivity(userId: string, workspaceId: string): void {
   const key = workspaceId;
   const ref = activeWorkspaceContainers.get(key);
   if (ref) {
      ref.lastActivityMs = Date.now();
   }
}

export async function hibernateWorkspaceContainer(userId: string, workspaceId: string): Promise<boolean> {
   const key = workspaceId;
   const ref = activeWorkspaceContainers.get(key);
   if (!ref || ref.isPaused) return false;

   try {
      await ref.container.pause();
      ref.isPaused = true;
      logInfo('[WorkspaceContainer]', `Hibernated container state for ${key}`);
      return true;
   } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logError('[WorkspaceContainer]', `Hibernation failed for ${key}:`, msg);
      return false;
   }
}

export async function unhibernateWorkspaceContainer(userId: string, workspaceId: string): Promise<boolean> {
   const key = workspaceId;
   const ref = activeWorkspaceContainers.get(key);
   if (!ref || !ref.isPaused) return false;

   try {
      await ref.container.unpause();
      ref.isPaused = false;
      logInfo('[WorkspaceContainer]', `Un-hibernated container state for ${key}`);
      return true;
   } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logError('[WorkspaceContainer]', `Un-hibernation failed for ${key}:`, msg);
      return false;
   }
}

export async function prewarmWorkspaceContainer(userId: string, workspaceId: string): Promise<Docker.Container> {
   const key = workspaceId;
   const existingRef = activeWorkspaceContainers.get(key);
   if (existingRef) return existingRef.container;

   return getOrCreateWorkspaceContainer(userId, workspaceId);
}

// =============================================================================
// AFK INACTIVITY REAPER DAEMON
// =============================================================================

// INTENT: Periodically sweep containers exceeding 30-minute inactivity thresholds.
// WHY: Prevents resource exhaustion from abandoned or zombie workspace sessions.
setInterval(async () => {
   const now = Date.now();
   for (const [key, ref] of activeWorkspaceContainers.entries()) {
      if (ref.lastActivityMs && now - ref.lastActivityMs > 30 * 60 * 1000) {
         logInfo('[WorkspaceContainer]', `AFK Timeout exceeded for ${key}. Force destroying...`);
         if (ref.cleanupTimeout) clearTimeout(ref.cleanupTimeout);
         activeWorkspaceContainers.delete(key);
         await ref.container.remove({ force: true }).catch(logCatch('[WorkspaceContainer] AFK reaper remove skipped:'));
         warmPoolManager.releaseTerminalContainer();
      }
   }
}, 5 * 60 * 1000).unref();