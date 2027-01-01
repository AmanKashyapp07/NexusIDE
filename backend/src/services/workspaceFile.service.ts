import * as Y from 'yjs';
import { syncDeleteToTerminal, syncFolderToTerminal, syncFileToTerminal } from '../terminal/terminalHandler.js';
import { getIO } from '../socket.js';
import { parseConflicts } from '../utils/conflictParser.js';
import { fileRepository, FileEntity } from '../repositories/file.repository.js';
import { getPool } from '../db.js';
import { logCatch, logDebug, logError, logWarn } from './logger.service.js';
import type { YTextInternalNode, YTextWithInternalStart } from '../../../shared/contracts.js';

export async function getWorkspaceFiles(workspaceId: string): Promise<FileEntity[]> {
   return fileRepository.getWorkspaceFiles(workspaceId);
}

export async function createWorkspaceFile(
   workspaceId: string,
   name: string,
   type: 'file' | 'directory',
   parentId: string | null = null,
   language?: string | null
): Promise<FileEntity> {
   let initialYjsState: Buffer | null = null;
   if (type === 'file') {
      const emptyDoc = new Y.Doc();
      initialYjsState = Buffer.from(Y.encodeStateAsUpdate(emptyDoc));
      emptyDoc.destroy();
   }

   const newFile = await fileRepository.insertFile(
      workspaceId,
      name,
      type,
      parentId || null,
      type === 'file' ? (language || 'javascript') : null,
      '',
      initialYjsState
   );

   fileRepository.findFilePath(workspaceId, newFile.id).then(filePath => {
      if (filePath) {
         type === 'directory' 
            ? syncFolderToTerminal(workspaceId, filePath).catch(logCatch('[WorkspaceFile] syncFolderToTerminal skipped:'))
            : syncFileToTerminal(workspaceId, newFile.id, '').catch(logCatch('[WorkspaceFile] syncFileToTerminal skipped:'));
      }
   }).catch(logCatch('[WorkspaceFile] findFilePath skipped:'));

   getIO()?.to(`presence-${workspaceId}`).emit('file-tree-update');
   getIO()?.to(`presence-${workspaceId}`).emit('file-created', { file: newFile });
   return newFile;
}

export async function getFileContent(workspaceId: string, fileId: string): Promise<string> {
   const { fileContentCache } = await import('../utils/redisCache.js');
   
   return fileContentCache.getOrFetch(
      `${fileId}`,
      async () => {
         const content = await fileRepository.findFileContent(fileId, workspaceId);
         if (content === null) throw new Error('File not found');
         return content;
      },
      5 * 60
   );
}

export interface AuthorRange {
   start: number;
   end: number;
   clientId: number;
}

export interface TimelineStep {
   stepIndex: number;
   text: string;
   authorRanges: AuthorRange[];
}

export function extractSnapshotFromYText(ytext: Y.Text): { text: string; authorRanges: AuthorRange[] } {
   let text = '';
   const ranges: AuthorRange[] = [];
   let runStart = 0;
   let runClient = -1;

   let node: YTextInternalNode | null = (ytext as unknown as YTextWithInternalStart)._start ?? null;
   while (node !== null) {
      if (!node.deleted) {
         const content = node.content?.getContent?.();
         const str = Array.isArray(content) ? content.join('') : (typeof content === 'string' ? content : '');
         for (let i = 0; i < str.length; i++) {
            const ch = str[i];
            const offset = text.length;
            if (ch === '\n') {
               if (runClient !== -1) {
                  ranges.push({ start: runStart, end: offset, clientId: runClient });
                  runClient = -1;
               }
               text += ch;
               runStart = text.length;
            } else {
               if (node.id.client !== runClient) {
                  if (runClient !== -1) ranges.push({ start: runStart, end: offset, clientId: runClient });
                  runStart = offset;
                  runClient = node.id.client;
               }
               text += ch;
            }
         }
      }
      node = node.right;
   }
   if (runClient !== -1 && text.length > runStart) {
      ranges.push({ start: runStart, end: text.length, clientId: runClient });
   }
   return { text, authorRanges: ranges };
}

export async function getFileHistory(
   workspaceId: string,
   fileId: string
): Promise<{
   authorMap: Record<string, { userId: string; username: string; color: string }>;
   updates?: string[] | undefined;
   yjsState?: string | undefined;
   totalSteps?: number;
   steps?: TimelineStep[];
}> {
   const { yjsStateCache } = await import('../utils/redisCache.js');

   const cached = await yjsStateCache.getOrFetch(
      `${fileId}:history`,
      async () => {
         const file = await fileRepository.findFileById(fileId, workspaceId);
         if (!file) throw new Error('File not found');
         return {
            yjs_state: file.yjs_state || null,
            author_map: (file.author_map as Record<string, { userId: string; username: string; color: string }>) || {}
         };
      },
      10 * 60
   );
   
   let baseState = cached?.yjs_state || null;
   // FIX: Hoist the file fetch used for baseState construction so it also covers
   // the author_map merge below — eliminating a duplicate SELECT on the same row.
   let hoistedFile: Awaited<ReturnType<typeof fileRepository.findFileById>> | null = null;
   if (!baseState) {
      hoistedFile = await fileRepository.findFileById(fileId, workspaceId);
      const content = hoistedFile?.content || '';
      const Y = await import('yjs');
      const doc = new Y.Doc({ gc: false });
      if (content) doc.getText('monaco').insert(0, content);
      baseState = Buffer.from(Y.encodeStateAsUpdate(doc));
      doc.destroy();
   }

   const authorMap: Record<string, { userId: string; username: string; color: string }> = { ...(cached?.author_map || {}) };

   // Reuse hoistedFile if already fetched; avoids a second round-trip to PostgreSQL
   try {
      const file = hoistedFile ?? await fileRepository.findFileById(fileId, workspaceId);
      if (file?.author_map) {
         Object.assign(authorMap, file.author_map);
      }
   } catch (err: unknown) {
      logDebug('[WorkspaceFile]', `author_map fetch skipped for ${fileId}:`, err instanceof Error ? err.message : String(err));
   }

   try {
      const docName = `${workspaceId}-${fileId}`;
      const { getDocsMap } = await import('../docsRegistry.js');
      const docsMap = getDocsMap();
      if (docsMap.has(docName)) {
         const liveDoc = await docsMap.get(docName)!;
         for (const [clientId, info] of liveDoc.authorMap.entries()) {
            authorMap[String(clientId)] = info;
         }
      }
   } catch (err: unknown) {
      logDebug('[WorkspaceFile]', `liveDoc authorMap lookup skipped for ${fileId}:`, err instanceof Error ? err.message : String(err));
   }

   try {
      // INTENT: Flush pending Write-Behind Redis buffer into PostgreSQL before retrieving full history
      const { crdtWriteBehindService } = await import('./crdtWriteBehind.service.js');
      await crdtWriteBehindService.flushFileBuffer(fileId).catch(logCatch('[WorkspaceFile] flushFileBuffer skipped:'));

      const updatesResult = await fileRepository.getFileUpdates(fileId);

      const Y = await import('yjs');
      const compositeDoc = new Y.Doc({ gc: false });
      const steps: TimelineStep[] = [{ stepIndex: 0, text: '', authorRanges: [] }];

      if (updatesResult.length > 0) {
         for (const row of updatesResult) {
            try {
               const uArr = new Uint8Array(row.update.buffer, row.update.byteOffset, row.update.byteLength);
               Y.applyUpdate(compositeDoc, uArr);
               const stepSnap = extractSnapshotFromYText(compositeDoc.getText('monaco'));
               steps.push({ stepIndex: steps.length, text: stepSnap.text, authorRanges: stepSnap.authorRanges });
            } catch (e) {
               logError('[getFileHistory]', 'Error applying update row:', e);
            }
         }
      } else if (baseState && baseState.length > 0) {
         try {
            const baseArr = new Uint8Array(baseState.buffer, baseState.byteOffset, baseState.byteLength);
            Y.applyUpdate(compositeDoc, baseArr);
            const baseSnap = extractSnapshotFromYText(compositeDoc.getText('monaco'));
            if (baseSnap.text) {
               steps.push({ stepIndex: steps.length, text: baseSnap.text, authorRanges: baseSnap.authorRanges });
            }
         } catch (e) {
            logError('[getFileHistory]', 'Error applying baseState:', e);
         }
      }

      // Also apply from live in-memory WSSharedDoc if present (may have unsaved edits)
      try {
         const docName = `${workspaceId}-${fileId}`;
         const { getDocsMap } = await import('../docsRegistry.js');
         const docsMap = getDocsMap();
         if (docsMap.has(docName)) {
            const liveDoc = await docsMap.get(docName)!;
            const liveState = Y.encodeStateAsUpdate(liveDoc);
            try {
               Y.applyUpdate(compositeDoc, liveState);
               const finalLiveSnap = extractSnapshotFromYText(compositeDoc.getText('monaco'));
               if (steps[steps.length - 1]?.text !== finalLiveSnap.text) {
                  steps.push({ stepIndex: steps.length, text: finalLiveSnap.text, authorRanges: finalLiveSnap.authorRanges });
               }
            } catch (applyErr: unknown) {
               logWarn('[WorkspaceFile]', `Live Yjs state merge failed for ${fileId}:`, applyErr instanceof Error ? applyErr.message : String(applyErr));
            }
         }
      } catch (regErr: unknown) {
         logDebug('[WorkspaceFile]', `docsRegistry lookup skipped for ${fileId}:`, regErr instanceof Error ? regErr.message : String(regErr));
      }

      const compositeYjsState = Buffer.from(Y.encodeStateAsUpdate(compositeDoc)).toString('base64');
      compositeDoc.destroy();

      return {
         yjsState: compositeYjsState,
         authorMap,
         updates: updatesResult.length > 0 ? updatesResult.map(r => r.update.toString('base64')) : undefined,
         totalSteps: steps.length,
         steps,
      };
   } catch (err) {
      logError('[getFileHistory]', 'Unexpected error:', err);
      return {
         yjsState: baseState ? baseState.toString('base64') : undefined,
         authorMap,
         totalSteps: 1,
         steps: [{ stepIndex: 0, text: '', authorRanges: [] }],
      };
   }
}

async function invalidateFileCache(fileId: string): Promise<void> {
   try {
      const { fileContentCache, yjsStateCache } = await import('../utils/redisCache.js');
      await Promise.all([
         fileContentCache.delete(fileId).catch(logCatch('[WorkspaceFile] File content cache delete skipped:')),
         yjsStateCache.delete(`${fileId}:history`).catch(logCatch('[WorkspaceFile] Cache delete skipped:'))
      ]);
   } catch (err: unknown) {
      logDebug('[WorkspaceFile]', `Redis cache invalidation skipped for ${fileId}:`, err instanceof Error ? err.message : String(err));
   }
}

export async function updateFileContent(workspaceId: string, fileId: string, content: string): Promise<void> {
   const ydoc = new Y.Doc({ gc: false });
   ydoc.getText('monaco').insert(0, content);
   const yjsState = Buffer.from(Y.encodeStateAsUpdate(ydoc));
   ydoc.destroy();

   await fileRepository.updateFileAndYjsState(fileId, content, yjsState, '{}');
   await invalidateFileCache(fileId);
   const { applyRestoredContentToLiveDocs } = await import('../docsRegistry.js');
   await applyRestoredContentToLiveDocs(workspaceId, [{ fileId, content }]);
}

export async function deleteWorkspaceFile(workspaceId: string, fileId: string): Promise<void> {
   const filePath = await fileRepository.findFilePath(workspaceId, fileId);
   await fileRepository.deleteFile(fileId, workspaceId);
   await invalidateFileCache(fileId);
   if (filePath) syncDeleteToTerminal(workspaceId, filePath).catch(logCatch('[WorkspaceFile] syncDeleteToTerminal skipped:'));
   getIO()?.to(`presence-${workspaceId}`).emit('file-tree-update');
   getIO()?.to(`presence-${workspaceId}`).emit('file-deleted', { fileId, workspaceId });
}

export async function getFileConflicts(workspaceId: string, fileId: string) {
   const content = await fileRepository.findFileContent(fileId, workspaceId);
   if (content === null) throw new Error('File not found');
   
   const conflicts = parseConflicts(content);
   const hasConflicts = conflicts.some(c => c.type === 'conflict');
   return { hasConflicts, conflicts };
}

export async function resolveFileConflict(
   workspaceId: string,
   fileId: string,
   resolvedContent: string,
   userId?: string
): Promise<void> {
   const client = await getPool().connect();
   try {
      const file = await fileRepository.findFileById(fileId, workspaceId);
      if (!file) throw new Error('File not found');

      await client.query('BEGIN');
      await client.query('UPDATE files SET content = $1, updated_at = NOW() WHERE id = $2', [resolvedContent, fileId]);
      await client.query('COMMIT');

      await invalidateFileCache(fileId);

      try {
         const { applyRestoredContentToLiveDocs } = await import('../docsRegistry.js');
         await applyRestoredContentToLiveDocs(workspaceId, [{ fileId, content: resolvedContent }]);
      } catch (yjsErr: unknown) {
         const msg = yjsErr instanceof Error ? yjsErr.message : String(yjsErr);
         logError('[ConflictResolver]', 'Yjs broadcast error (non-fatal):', msg);
      }

      const filePath = await fileRepository.findFilePath(workspaceId, fileId);

      if (filePath && userId) {
         const { getRunningContainer } = await import('../sandbox/workspaceContainer.js');
         try {
            const container = getRunningContainer(userId, workspaceId);
            if (container) {
               const exec = await container.exec({
                  Cmd: ['git', 'add', filePath],
                  WorkingDir: `/workspaces/${workspaceId}`
               });
               await exec.start({ Detach: true });
            }
         } catch (e: unknown) {
            logError('[ConflictResolver]', 'git add failed:', e);
         }
      }
      
      getIO()?.to(`presence-${workspaceId}`).emit('conflict-resolved', { workspaceId, fileId });
   } catch (err) {
      await client.query('ROLLBACK').catch(logCatch('[WorkspaceFile] Conflict rollback skipped:'));
      throw err;
   } finally {
      client.release();
   }
}
