/**
 * Purpose: Content-Addressable Storage (CAS) Garbage Collector.
 * High-Level Architecture: Safely identifies and purges unreferenced `git_blobs` and `git_trees`
 * that are no longer linked to active `git_commits` or directory Merkle DAG trees.
 */

import { getPool } from '../db.js';
import { log } from './logger.service.js';
import { withDistributedLock } from './distributedLock.service.js';
import { objectStorage } from './objectStorage.service.js';
import { SNAPSHOT_CONSTANTS } from '../config/constants.js';

export interface CasGcStats {
  blobsPurged: number;
  treesPurged: number;
  reclaimedBytes: number;
}

const DEFAULT_GRACE_MINUTES = SNAPSHOT_CONSTANTS.GC_DEFAULT_GRACE_MINUTES;

export interface CasGcDeps {
  getPoolFn?: typeof getPool;
  withLock?: typeof withDistributedLock;
  deleteBlobs?: (hashes: string[]) => Promise<number>;
  isObjectStorageEnabled?: () => boolean;
}

export class CASGarbageCollectorService {
  private readonly getPoolFn: typeof getPool;
  private readonly withLock: typeof withDistributedLock;
  private readonly deleteBlobs: (hashes: string[]) => Promise<number>;
  private readonly isObjectStorageEnabled: () => boolean;

  constructor(deps: CasGcDeps = {}) {
    this.getPoolFn = deps.getPoolFn ?? getPool;
    this.withLock = deps.withLock ?? withDistributedLock;
    this.deleteBlobs = deps.deleteBlobs ?? ((hashes) => objectStorage.deleteBlobs(hashes));
    this.isObjectStorageEnabled = deps.isObjectStorageEnabled ?? (() => objectStorage.isEnabled());
  }

  /**
   * Scans and hard-deletes orphaned git_blobs and git_trees older than `graceMinutes`
   * under a distributed lock so concurrent snapshot commits never race with sweeps.
   */
  async runGarbageCollection(graceMinutes: number = DEFAULT_GRACE_MINUTES): Promise<CasGcStats> {
    const stats = await this.withLock('lock:cas:gc', SNAPSHOT_CONSTANTS.GC_LOCK_TTL_MS, async (): Promise<CasGcStats> => {
      const pool = this.getPoolFn();
      let blobsPurged = 0;
      let treesPurged = 0;
      let reclaimedBytes = 0;

      // 1. Purge unreferenced git_trees older than grace window
      try {
        const unreferencedTreesRes = await pool.query<{ hash: string }>(
          `
          SELECT hash FROM git_trees
          WHERE created_at < NOW() - make_interval(mins => $1)
            AND NOT EXISTS (
              SELECT 1 FROM git_commits c
              WHERE c.root_tree_hash = git_trees.hash
            )
          `,
          [graceMinutes]
        );

        if (unreferencedTreesRes.rows.length > 0) {
          const treeHashes = unreferencedTreesRes.rows.map(r => r.hash);
          const deleteTreesRes = await pool.query(
            'DELETE FROM git_trees WHERE hash = ANY($1::text[])',
            [treeHashes]
          );
          treesPurged = deleteTreesRes.rowCount || 0;
        }
      } catch (err) {
        log('🧹 CAS GC', `Tree GC info: ${err instanceof Error ? err.message : String(err)}`);
      }

      // 2. Purge unreferenced git_blobs older than grace window
      // Single CTE materializes referenced blob hashes once instead of O(B * T * E) correlated jsonb_array_elements scans.
      try {
        const unreferencedBlobsRes = await pool.query<{ hash: string; size_bytes: number }>(
          `
          WITH referenced AS (
            SELECT DISTINCT elem->>'hash' AS hash
            FROM git_trees t, jsonb_array_elements(t.entries::jsonb) elem
            WHERE elem->>'hash' IS NOT NULL
          )
          SELECT b.hash, b.size_bytes FROM git_blobs b
          WHERE b.created_at < NOW() - make_interval(mins => $1)
            AND NOT EXISTS (
              SELECT 1 FROM files f WHERE f.blob_hash = b.hash
            )
            AND NOT EXISTS (
              SELECT 1 FROM referenced r WHERE r.hash = b.hash
            )
          `,
          [graceMinutes]
        );

        if (unreferencedBlobsRes.rows.length > 0) {
          const blobHashes = unreferencedBlobsRes.rows.map(r => r.hash);
          reclaimedBytes = unreferencedBlobsRes.rows.reduce((sum, r) => sum + (Number(r.size_bytes) || 0), 0);

          const deleteBlobsRes = await pool.query(
            'DELETE FROM git_blobs WHERE hash = ANY($1::text[])',
            [blobHashes]
          );
          blobsPurged = deleteBlobsRes.rowCount || 0;

          if (blobsPurged > 0 && this.isObjectStorageEnabled()) {
            await this.deleteBlobs(blobHashes.map(h => h.trim()));
          }
        }
      } catch (err) {
        log('🧹 CAS GC', `Blob GC info: ${err instanceof Error ? err.message : String(err)}`);
      }

      log('🧹 CAS GC', `Purged ${blobsPurged} blobs (${(reclaimedBytes / 1024 / 1024).toFixed(2)} MB reclaimed), ${treesPurged} trees (grace=${graceMinutes}m).`);

      return { blobsPurged, treesPurged, reclaimedBytes };
    });

    return stats ?? { blobsPurged: 0, treesPurged: 0, reclaimedBytes: 0 };
  }
}

export const casGarbageCollector = new CASGarbageCollectorService();
