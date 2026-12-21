/**
 * Purpose: Content-Addressable Storage (CAS) Garbage Collector.
 * High-Level Architecture: Safely identifies and purges unreferenced `git_blobs` and `git_trees`
 * that are no longer linked to active `git_commits` or directory Merkle DAG trees.
 */

import { getPool } from '../db.js';
import { log } from './logger.service.js';
import { withDistributedLock } from './distributedLock.service.js';
import { objectStorage } from './objectStorage.service.js';

export interface CasGcStats {
  blobsPurged: number;
  treesPurged: number;
  reclaimedBytes: number;
}

const DEFAULT_GRACE_MINUTES = 5;

export class CASGarbageCollectorService {
  /**
   * Scans and hard-deletes orphaned git_blobs and git_trees older than `graceMinutes`
   * under a distributed lock so concurrent snapshot commits never race with sweeps.
   */
  async runGarbageCollection(graceMinutes: number = DEFAULT_GRACE_MINUTES): Promise<CasGcStats> {
    const stats = await withDistributedLock('lock:cas:gc', 30000, async (): Promise<CasGcStats> => {
      const pool = getPool();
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
              WHERE c.root_tree_hash = git_trees.hash OR c.tree_hash = git_trees.hash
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
      try {
        const unreferencedBlobsRes = await pool.query<{ hash: string; size_bytes: number }>(
          `
          SELECT b.hash, b.size_bytes FROM git_blobs b
          WHERE b.created_at < NOW() - make_interval(mins => $1)
            AND NOT EXISTS (
              SELECT 1 FROM files f WHERE f.blob_hash = b.hash
            )
            AND NOT EXISTS (
              SELECT 1 FROM git_trees t, jsonb_array_elements(t.entries::jsonb) elem
              WHERE elem->>'hash' = b.hash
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

          if (blobsPurged > 0 && objectStorage.isEnabled()) {
            await objectStorage.deleteBlobs(blobHashes.map(h => h.trim()));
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
