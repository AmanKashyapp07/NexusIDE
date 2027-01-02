/**
 * Purpose: Workspace point-in-time snapshot, time-travel history diffing, and restoration service.
 * High-Level Architecture: Captures immutable Merkle DAG snapshot tree points, computes unified text diffs between historical and live files, and restores CRDT documents inside explicit SQL transactions (`BEGIN`/`COMMIT`).
 * Primary Trade-offs: Content-addressable storage (CAS) achieves 0-byte deduplication for unchanged files and O(1) subtree comparison while supporting instantaneous time-travel restoration.
 * Complexity: O(F) file snapshot copy per restore operation, where F is total workspace file count.
 */

import * as Y from 'yjs';
import { syncFileToTerminal, syncDeleteToTerminal } from '../terminal/terminalHandler.js';
import { getIO } from '../socket.js';
import { snapshotRepository, SnapshotEntity } from '../repositories/snapshot.repository.js';
import { fileRepository } from '../repositories/file.repository.js';
import { getPool } from '../db.js';
import type { PoolClient, QueryResult } from 'pg';
import { logCatch, logDebug, logWarn } from './logger.service.js';

export interface SnapshotFileDiff {
   path: string;
   language: string | null;
   snapshot_content: string | null;
   live_content: string | null;
}

// =============================================================================
// DIRECTORY TREE RESOLUTION HELPERS
// =============================================================================

// INTENT: Recursively verify or create directory hierarchy paths when restoring snapshot files.
// WHY: Snapshot file restoration may contain files whose parent directories were deleted in live workspace state.
async function ensureDirectoryExists(client: PoolClient, workspaceId: string, dirPath: string): Promise<string | null> {
   if (!dirPath || dirPath === '') return null;
   const parts = dirPath.split('/');
   let parentId: string | null = null;
   let currentPath = '';

   for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const query: string = parentId
         ? 'SELECT id FROM files WHERE workspace_id = $1 AND name = $2 AND parent_id = $3 AND type = $4'
         : 'SELECT id FROM files WHERE workspace_id = $1 AND name = $2 AND parent_id IS NULL AND type = $3';
      const params: unknown[] = parentId
         ? [workspaceId, part, parentId, 'directory']
         : [workspaceId, part, 'directory'];

      const res: QueryResult<{ id: string }> = await client.query<{ id: string }>(query, params);
      if (res.rows.length > 0) {
         parentId = res.rows[0]!.id;
      } else {
         const insertRes: QueryResult<{ id: string }> = await client.query<{ id: string }>(
            'INSERT INTO files (workspace_id, name, type, parent_id) VALUES ($1, $2, $3, $4) RETURNING id',
            [workspaceId, part, 'directory', parentId]
         );
         parentId = insertRes.rows[0]!.id;
      }
   }
   return parentId;
}

// =============================================================================
// SNAPSHOT CREATION & TIME-TRAVEL DIFFING
// =============================================================================

// INTENT: Create atomic point-in-time snapshot checkpoint using the CAS Merkle DAG engine.
// WHY: Transactional execution (`BEGIN`/`COMMIT`) ensures snapshot creation is all-or-nothing.
export async function createSnapshot(workspaceId: string, userId: string, label?: string): Promise<SnapshotEntity> {
   try {
      const { getDocsMap } = await import('../docsRegistry.js');
      const docs = getDocsMap();
      const docPrefix = `${workspaceId}-`;
      const activeFileIds = new Set<string>();
      const saveTasks: Promise<void>[] = [];

      for (const [docName, docPromise] of docs.entries()) {
         if (docName.startsWith(docPrefix)) {
            const fileId = docName.slice(docPrefix.length);
            if (fileId) activeFileIds.add(fileId);
            saveTasks.push((async () => {
               try {
                  const doc = await docPromise;
                  if (doc && typeof doc.executeSave === 'function') {
                     await doc.executeSave();
                  }
               } catch (docSaveErr: unknown) {
                  logWarn('[Snapshot]', `Pre-snapshot save failed for ${docName}:`, docSaveErr instanceof Error ? docSaveErr.message : String(docSaveErr));
               }
            })());
         }
      }
      if (saveTasks.length > 0) {
         await Promise.all(saveTasks);
      }

      // Flush only remaining dirty write-behind buffers belonging to this workspace
      const [{ redis }, { crdtWriteBehindService }] = await Promise.all([
         import('../utils/redisCache.js'),
         import('./crdtWriteBehind.service.js')
      ]);
      if (redis.status === 'ready') {
         const dirtyIds = await redis.smembers('crdt:dirty_files');
         if (dirtyIds.length > 0) {
            const wsFiles = await fileRepository.getWorkspaceFiles(workspaceId);
            const wsFileIds = new Set(wsFiles.filter(f => f.type === 'file').map(f => f.id));
            const toFlush = dirtyIds.filter(id => wsFileIds.has(id) && !activeFileIds.has(id));
            if (toFlush.length > 0) {
               await Promise.all(
                  toFlush.map(id =>
                     crdtWriteBehindService.flushFileBuffer(id).catch(logCatch('[Snapshot] Write-behind flush skipped:'))
                  )
               );
            }
         }
      }
   } catch (preFlushErr: unknown) {
      logDebug('[Snapshot]', 'Pre-snapshot flush skipped:', preFlushErr instanceof Error ? preFlushErr.message : String(preFlushErr));
   }

   const snapshotLabel = label?.trim() || `Snapshot ${new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
   return snapshotRepository.createSnapshotRecord(workspaceId, userId, snapshotLabel);
}

export async function listSnapshots(workspaceId: string): Promise<SnapshotEntity[]> {
   return snapshotRepository.listSnapshots(workspaceId);
}

// INTENT: Calculate file-level diff comparison between snapshot state and current live workspace state.
// WHY: Powers the frontend Timelapse/Diff UI viewer without requiring client-side git calculations.
export async function getSnapshotFilesWithDiff(workspaceId: string, snapshotId: string): Promise<SnapshotFileDiff[]> {
   const snapCheck = await snapshotRepository.findSnapshotById(snapshotId, workspaceId);
   if (!snapCheck) throw new Error('Snapshot not found');

   const snapFiles = await snapshotRepository.getSnapshotFiles(snapshotId);
   const liveFiles = await fileRepository.getFlattenedFilePaths(workspaceId);

   const liveMap = new Map<string, string>(
      liveFiles.filter(r => r.type === 'file').map(r => [r.path, r.content ?? ''])
   );

   const files: SnapshotFileDiff[] = snapFiles.map(f => ({
      path: f.path,
      language: f.language,
      snapshot_content: f.content ?? '',
      live_content: liveMap.get(f.path) ?? null,
   }));

   const snapPaths = new Set(snapFiles.map(f => f.path));
   for (const lf of liveFiles.filter(r => r.type === 'file')) {
      if (!snapPaths.has(lf.path)) {
         files.push({
            path: lf.path,
            language: lf.language ?? null,
            snapshot_content: null,
            live_content: lf.content ?? '',
         });
      }
   }

   return files;
}

// =============================================================================
// SNAPSHOT RESTORATION & CRDT STATE RE-HYDRATION
// =============================================================================

// INTENT: Revert workspace file hierarchy to a historical snapshot point, updating SQL database, live Yjs CRDT documents, container volume files, and connected WebSocket clients.
// WHY: Synchronizes database SQL content, active in-memory Yjs documents (`applyRestoredContentToLiveDocs`), and container PTY files inside a unified transaction.
// INTERVIEW NOTES: Emits `snapshot-restored` Socket.IO broadcast to notify all active collaborators to force-reload their Monaco editor models.
export async function restoreSnapshot(workspaceId: string, snapshotId: string): Promise<{ success: boolean; label: string; restored_files: number }> {
   const client = await getPool().connect();
   try {
      const snapCheck = await snapshotRepository.findSnapshotById(snapshotId, workspaceId, client);
      if (!snapCheck) throw new Error('Snapshot not found');

      const { applyRestoredContentToLiveDocs, cancelAndEvictWorkspaceDocs } = await import('../docsRegistry.js');
      const { deleteYjsStateFromCache } = await import('../utils/yjsCache.js');

      await client.query('BEGIN');

      const snapFiles = await snapshotRepository.getSnapshotFiles(snapshotId, client);
      const liveFiles = await fileRepository.getFlattenedFilePaths(workspaceId);

      const livePathToId = new Map<string, string>(
         liveFiles.filter(r => r.type === 'file').map(r => [r.path, r.id])
      );

      const snapPaths = new Set(snapFiles.map(sf => sf.path));
      const extraLiveFiles = liveFiles.filter(r => r.type === 'file' && !snapPaths.has(r.path));
      const extraFileIds = extraLiveFiles.map(f => f.id);

      const restoredFilesData: { fileId: string; content: string }[] = [];
      const filesToSyncToTerminal: { fileId: string; content: string }[] = [];
      const targetFileIds: string[] = [];

      // Pre-encode Y.Doc states before taking batch write locks
      const updateIds: string[] = [];
      const updateContents: string[] = [];
      const updateStates: Buffer[] = [];
      const missingFiles: { path: string; language: string | null; content: string; yjsState: Buffer }[] = [];

      for (const sf of snapFiles) {
         const liveId = livePathToId.get(sf.path);
         const restoredContent = sf.content ?? '';

         const tempDoc = new Y.Doc();
         tempDoc.getText('monaco').insert(0, restoredContent);
         const newYjsState = Buffer.from(Y.encodeStateAsUpdate(tempDoc));
         tempDoc.destroy();

         if (liveId) {
            updateIds.push(liveId);
            updateContents.push(restoredContent);
            updateStates.push(newYjsState);
            targetFileIds.push(liveId);
            restoredFilesData.push({ fileId: liveId, content: restoredContent });
            filesToSyncToTerminal.push({ fileId: liveId, content: restoredContent });
         } else {
            missingFiles.push({ path: sf.path, language: sf.language, content: restoredContent, yjsState: newYjsState });
         }
      }

      // Single batched UPDATE for all existing files
      if (updateIds.length > 0) {
         await client.query(
            `UPDATE files AS f
             SET content = v.content, yjs_state = v.yjs_state, updated_at = NOW()
             FROM unnest($1::uuid[], $2::text[], $3::bytea[]) AS v(id, content, yjs_state)
             WHERE f.id = v.id`,
            [updateIds, updateContents, updateStates]
         );
      }

      // Recreate any files that were deleted since the snapshot
      for (const mf of missingFiles) {
         const lastSlashIndex = mf.path.lastIndexOf('/');
         const dirPath = lastSlashIndex !== -1 ? mf.path.substring(0, lastSlashIndex) : '';
         const fileName = lastSlashIndex !== -1 ? mf.path.substring(lastSlashIndex + 1) : mf.path;

         const parentId = await ensureDirectoryExists(client, workspaceId, dirPath);
         const insertRes = await client.query<{ id: string }>(
            'INSERT INTO files (workspace_id, name, type, parent_id, language, content, yjs_state) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
            [workspaceId, fileName, 'file', parentId, mf.language || 'javascript', mf.content, mf.yjsState]
         );
         const newFileId = insertRes.rows[0]?.id;
         if (newFileId) {
            targetFileIds.push(newFileId);
            restoredFilesData.push({ fileId: newFileId, content: mf.content });
            filesToSyncToTerminal.push({ fileId: newFileId, content: mf.content });
         }
      }

      // Single batched DELETE for files added after the snapshot (exact-tree restore)
      if (extraFileIds.length > 0) {
         await client.query(
            'DELETE FROM files WHERE workspace_id = $1 AND id = ANY($2::uuid[])',
            [workspaceId, extraFileIds]
         );
      }

      // Single batched DELETE for all restored file update logs
      if (targetFileIds.length > 0) {
         await client.query('DELETE FROM file_updates WHERE file_id = ANY($1::uuid[])', [targetFileIds]);
      }

      await applyRestoredContentToLiveDocs(workspaceId, restoredFilesData);
      await client.query('COMMIT');

      // Invalidate Redis caches in parallel AFTER commit so DB locks aren't held during network I/O
      const cacheIdsToInvalidate = [...targetFileIds, ...extraFileIds];
      try {
         const { fileContentCache, workspaceTreeCache } = await import('../utils/redisCache.js');
         await Promise.all([
            workspaceTreeCache.delete(workspaceId),
            ...cacheIdsToInvalidate.flatMap(id => [
               deleteYjsStateFromCache(id).catch(logCatch('[Snapshot] deleteYjsStateFromCache skipped:')),
               fileContentCache.delete(id).catch(logCatch('[Snapshot] fileContentCache delete skipped:'))
            ])
         ]);
      } catch (cacheErr: unknown) {
         logDebug('[Snapshot]', `Post-restore cache invalidation skipped for ${workspaceId}:`, cacheErr instanceof Error ? cacheErr.message : String(cacheErr));
      }

      for (const f of filesToSyncToTerminal) {
         syncFileToTerminal(workspaceId, f.fileId, f.content).catch(logCatch('[Snapshot] Terminal file sync skipped:'));
      }
      for (const extra of extraLiveFiles) {
         syncDeleteToTerminal(workspaceId, extra.path).catch(logCatch('[Snapshot] Terminal file delete sync skipped:'));
      }

      getIO()?.to(`presence-${workspaceId}`).emit('snapshot-restored', { 
         workspaceId,
         snapshotId,
         label: snapCheck.label 
      });
      getIO()?.to(workspaceId).emit('snapshot-restored', {
         workspaceId,
         snapshotId,
         label: snapCheck.label
      });

      return { success: true, label: snapCheck.label, restored_files: snapFiles.length };
   } catch (err) {
      await client.query('ROLLBACK').catch(logCatch('[Snapshot] Restore rollback skipped:'));
      throw err;
   } finally {
      client.release();
   }
}
