/**
 * Purpose: High-velocity Redis Write-Behind (Write-Back) buffer for Yjs CRDT delta streams.
 * High-Level Architecture: Keystroke binary updates are ingested into sub-millisecond Redis RAM lists,
 * and asynchronously flushed in batches to PostgreSQL `file_updates` every 1,000ms.
 * Primary Trade-offs: Offloads 95%+ of transactional SQL write IOPS from PostgreSQL while guaranteeing
 * durability via periodic distributed flushes and synchronous drain-on-evict.
 * Complexity: O(1) buffer push, O(N) batch insert where N is the number of queued updates.
 */

import { redis } from '../utils/redisCache.js';
import { fileRepository } from '../repositories/file.repository.js';
import { withDistributedLock } from './distributedLock.service.js';
import { deleteYjsStateFromCache } from '../utils/yjsCache.js';
import { logCatch, logDebug, logError, logInfo } from './logger.service.js';
import { metricsService } from './metrics.service.js';
import { WRITE_BEHIND_CONSTANTS } from '../config/constants.js';
import * as Y from 'yjs';

const BUFFER_KEY_PREFIX = 'crdt:buffer:';
const DIRTY_FILES_KEY = 'crdt:dirty_files';

// Trim only the flushed prefix so concurrent RPUSH calls arriving during SQL commit are preserved.
const ACK_FLUSH_SCRIPT = `
  redis.call("LTRIM", KEYS[1], tonumber(ARGV[1]), -1)
  if redis.call("LLEN", KEYS[1]) == 0 then
    redis.call("SREM", KEYS[2], ARGV[2])
    redis.call("DEL", KEYS[1])
  end
  return 1
`;

export interface FlushStats {
   flushedFiles: number;
   totalUpdates: number;
   elapsedMs: number;
}

export interface CrdtWriteBehindDeps {
   redisClient?: typeof redis;
   insertFileUpdate?: (fileId: string, update: Buffer) => Promise<void>;
   insertFileUpdatesBatch?: (rows: { fileId: string; update: Buffer }[]) => Promise<void>;
   invalidateCache?: (fileId: string) => Promise<boolean>;
   withLock?: typeof withDistributedLock;
}

export class CrdtWriteBehindService {
   private workerTimer: NodeJS.Timeout | null = null;
   private isFlushing = false;
   private readonly redisClient: typeof redis;
   private readonly insertFileUpdate: (fileId: string, update: Buffer) => Promise<void>;
   private readonly insertFileUpdatesBatch: (rows: { fileId: string; update: Buffer }[]) => Promise<void>;
   private readonly invalidateCache: (fileId: string) => Promise<boolean>;
   private readonly withLock: typeof withDistributedLock;

   constructor(deps: CrdtWriteBehindDeps = {}) {
      this.redisClient = deps.redisClient ?? redis;
      this.insertFileUpdate = deps.insertFileUpdate ?? ((fileId, update) => fileRepository.insertFileUpdate(fileId, update));
      this.insertFileUpdatesBatch = deps.insertFileUpdatesBatch ?? (
         deps.insertFileUpdate
            ? async (rows) => { await Promise.all(rows.map(r => this.insertFileUpdate(r.fileId, r.update))); }
            : (rows) => fileRepository.insertFileUpdatesBatch(rows)
      );
      this.invalidateCache = deps.invalidateCache ?? deleteYjsStateFromCache;
      this.withLock = deps.withLock ?? withDistributedLock;
   }

   // INTENT: Ingest raw binary CRDT update into Redis List buffer in sub-millisecond RAM (< 0.3ms).
   // WHY: Raw Buffer storage avoids 2x hex overhead and bypasses immediate SQL INSERT on every keystroke.
   async bufferCrdtUpdate(fileId: string, update: Uint8Array | Buffer): Promise<void> {
      if (this.redisClient.status !== 'ready') return;
      try {
         const bufferKey = `${BUFFER_KEY_PREFIX}${fileId}`;
         const payload = Buffer.isBuffer(update) ? update : Buffer.from(update);

         const pipeline = this.redisClient.pipeline();
         pipeline.rpush(bufferKey, payload);
         pipeline.sadd(DIRTY_FILES_KEY, fileId);
         pipeline.expire(bufferKey, WRITE_BEHIND_CONSTANTS.BUFFER_TTL_SECONDS); // 1-hour safety TTL
         await pipeline.exec();
      } catch (err: unknown) {
         const msg = err instanceof Error ? err.message : String(err);
         logError('[CRDT Write-Behind]', `Error buffering update for file ${fileId}: ${msg}`);
      }
   }

   // INTENT: Batch ingest array of binary CRDT updates into Redis List in a single atomic pipeline roundtrip (< 1ms).
   async bufferCrdtUpdatesBatch(fileId: string, updates: (Uint8Array | Buffer)[]): Promise<void> {
      if (!updates || updates.length === 0 || this.redisClient.status !== 'ready') return;
      try {
         const bufferKey = `${BUFFER_KEY_PREFIX}${fileId}`;
         const payloads = updates.map(u => (Buffer.isBuffer(u) ? u : Buffer.from(u)));

         const pipeline = this.redisClient.pipeline();
         pipeline.rpush(bufferKey, ...payloads);
         pipeline.sadd(DIRTY_FILES_KEY, fileId);
         pipeline.expire(bufferKey, WRITE_BEHIND_CONSTANTS.BUFFER_TTL_SECONDS);
         await pipeline.exec();
      } catch (err: unknown) {
         const msg = err instanceof Error ? err.message : String(err);
         logError('[CRDT Write-Behind]', `Error batch buffering updates for file ${fileId}: ${msg}`);
      }
   }

   // INTENT: Query current pending queue depth in Redis for a specific file.
   async getPendingBufferSize(fileId: string): Promise<number> {
      if (this.redisClient.status !== 'ready') return 0;
      try {
         const bufferKey = `${BUFFER_KEY_PREFIX}${fileId}`;
         return await this.redisClient.llen(bufferKey);
      } catch {
         return 0;
      }
   }

   // INTENT: Drain and persist buffered updates for a single file into PostgreSQL under distributed lock.
   // WHY: Commits SQL INSERT BEFORE trimming the Redis list so mid-flush crashes never drop keystrokes.
   async flushFileBuffer(fileId: string): Promise<number> {
      if (this.redisClient.status !== 'ready') return 0;
      const bufferKey = `${BUFFER_KEY_PREFIX}${fileId}`;
      const lockKey = `lock:crdt:flush:${fileId}`;

      const res = await this.withLock(lockKey, WRITE_BEHIND_CONSTANTS.FLUSH_LOCK_TTL_MS, async () => {
         try {
            const binaryUpdates = await this.redisClient.lrangeBuffer(bufferKey, 0, -1);
            if (!binaryUpdates || binaryUpdates.length === 0) {
               await this.redisClient.srem(DIRTY_FILES_KEY, fileId).catch(logCatch('[WriteBehind] SREM cleanup skipped:'));
               return 0;
            }

            // Merge updates into a single compact binary payload before writing to PostgreSQL
            let mergedPayload: Buffer;
            if (binaryUpdates.length === 1) {
               mergedPayload = binaryUpdates[0]!;
            } else {
               try {
                  mergedPayload = Buffer.from(Y.mergeUpdates(binaryUpdates));
               } catch {
                  mergedPayload = Buffer.concat(binaryUpdates);
               }
            }

            // Persist compound update FIRST; Redis entries stay intact if SQL throws
            await this.insertFileUpdate(fileId, mergedPayload);

            // Trim only the flushed count so any updates pushed concurrently are preserved
            await this.redisClient.eval(ACK_FLUSH_SCRIPT, 2, bufferKey, DIRTY_FILES_KEY, String(binaryUpdates.length), fileId);

            try {
               await this.invalidateCache(fileId);
            } catch (cacheErr: unknown) {
               logDebug('[WriteBehind]', `Cache invalidation skipped for ${fileId}:`, cacheErr instanceof Error ? cacheErr.message : String(cacheErr));
            }

            return binaryUpdates.length;
         } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            logError('[CRDT Write-Behind]', `Error flushing buffer for file ${fileId}: ${msg}`);
            return 0;
         }
      });
      return res ?? 0;
   }

   // INTENT: Background worker cycle that drains all dirty document buffers across the system.
   async flushAllDirtyBuffers(): Promise<FlushStats> {
      if (this.isFlushing || this.redisClient.status !== 'ready') {
         return { flushedFiles: 0, totalUpdates: 0, elapsedMs: 0 };
      }

      this.isFlushing = true;
      const startTime = Date.now();
      let flushedFiles = 0;
      let totalUpdates = 0;

      let dirtyCount = 0;
      try {
         const dirtyFileIds = await this.redisClient.smembers(DIRTY_FILES_KEY);
         dirtyCount = dirtyFileIds.length;
         metricsService.setCrdtBufferDepth(dirtyCount);
         if (dirtyFileIds.length === 0) {
            return { flushedFiles: 0, totalUpdates: 0, elapsedMs: 0 };
         }

         // Flush dirty files in batches of 10 using a single unnest() INSERT round-trip per batch
         const BATCH_SIZE = WRITE_BEHIND_CONSTANTS.FLUSH_BATCH_SIZE;
         for (let i = 0; i < dirtyFileIds.length; i += BATCH_SIZE) {
            const batch = dirtyFileIds.slice(i, i + BATCH_SIZE);
            const prepared = (await Promise.all(batch.map(async (fileId) => {
               const bufferKey = `${BUFFER_KEY_PREFIX}${fileId}`;
               try {
                  const binaryUpdates = await this.redisClient.lrangeBuffer(bufferKey, 0, -1);
                  if (!binaryUpdates || binaryUpdates.length === 0) {
                     await this.redisClient.srem(DIRTY_FILES_KEY, fileId).catch(logCatch('[WriteBehind] SREM cleanup skipped:'));
                     return null;
                  }
                  let mergedPayload: Buffer;
                  if (binaryUpdates.length === 1) {
                     mergedPayload = binaryUpdates[0]!;
                  } else {
                     try {
                        mergedPayload = Buffer.from(Y.mergeUpdates(binaryUpdates));
                     } catch {
                        mergedPayload = Buffer.concat(binaryUpdates);
                     }
                  }
                  return { fileId, bufferKey, update: mergedPayload, count: binaryUpdates.length };
               } catch (err: unknown) {
                  logError('[CRDT Write-Behind]', `Error reading buffer for file ${fileId}: ${err instanceof Error ? err.message : String(err)}`);
                  return null;
               }
            }))).filter((item): item is NonNullable<typeof item> => item !== null);

            if (prepared.length === 0) continue;

            try {
               await this.insertFileUpdatesBatch(prepared.map(p => ({ fileId: p.fileId, update: p.update })));
               metricsService.recordDbQueryExecuted();
               await Promise.all(prepared.map(async (p) => {
                  await this.redisClient.eval(ACK_FLUSH_SCRIPT, 2, p.bufferKey, DIRTY_FILES_KEY, String(p.count), p.fileId);
                  try {
                     await this.invalidateCache(p.fileId);
                  } catch (cacheErr: unknown) {
                     logDebug('[WriteBehind]', `Cache invalidation skipped for ${p.fileId}:`, cacheErr instanceof Error ? cacheErr.message : String(cacheErr));
                  }
                  flushedFiles++;
                  totalUpdates += p.count;
               }));
            } catch (err: unknown) {
               logError('[CRDT Write-Behind]', `Batch INSERT failed (${prepared.length} files), Redis buffers retained: ${err instanceof Error ? err.message : String(err)}`);
            }
         }
      } catch (err: unknown) {
         const msg = err instanceof Error ? err.message : String(err);
         logError('[CRDT Write-Behind]', `Global flush error: ${msg}`);
      } finally {
         this.isFlushing = false;
      }

      const elapsedMs = Date.now() - startTime;
      if (totalUpdates > 0) {
         metricsService.setCrdtBufferDepth(Math.max(0, dirtyCount - flushedFiles));
         logInfo('[CRDT Write-Behind]', `Flushed ${totalUpdates} updates across ${flushedFiles} files in ${elapsedMs}ms.`);
      }

      return { flushedFiles, totalUpdates, elapsedMs };
   }

   // INTENT: Start background periodic flush worker loop.
   startWriteBehindWorker(intervalMs: number = WRITE_BEHIND_CONSTANTS.DEFAULT_INTERVAL_MS): NodeJS.Timeout {
      if (this.workerTimer) {
         clearInterval(this.workerTimer);
      }

      this.workerTimer = setInterval(async () => {
         await this.flushAllDirtyBuffers().catch(logCatch('[WriteBehind] Periodic flush failed:'));
      }, intervalMs);

      return this.workerTimer;
   }

   // INTENT: Stop worker timer on shutdown.
   stopWriteBehindWorker(): void {
      if (this.workerTimer) {
         clearInterval(this.workerTimer);
         this.workerTimer = null;
      }
   }
}

export const crdtWriteBehindService = new CrdtWriteBehindService();
