import { readdir, lstat } from 'fs/promises';
import * as path from 'path';
import { WebSocket } from 'ws';
import type Docker from 'dockerode';
import { getIO } from '../socket.js';
import { WORKSPACE_DATA_DIR } from '../sandbox/pool.js';
import { TERMINAL_CONSTANTS } from '../config/constants.js';
import { logDebug } from '../services/logger.service.js';
import type { TerminalWatcherEntry } from '../types/terminal.types.js';
import {
   dbCreateFile,
   dbDeleteFile,
   dbRenameFile,
   dbUpdateFileExternal,
   getWorkspaceFilesMap,
   hasActiveYjsDoc,
   isInWriteCooldown,
   readContainerFileContent
} from './terminalSync.js';

const MAX_FILE_SIZE_BYTES = TERMINAL_CONSTANTS.WATCHER_MAX_FILE_SIZE_BYTES;
const MAX_WATCH_DEPTH = TERMINAL_CONSTANTS.WATCHER_MAX_DEPTH;
const EXCLUDED_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.cache', '__pycache__', '.venv', 'venv']);

async function scanWorkspaceHostDir(
   wsHostRoot: string,
   currentDir: string,
   depth: number,
   out: Map<string, TerminalWatcherEntry>
): Promise<void> {
   if (depth > MAX_WATCH_DEPTH) return;
   let entries;
   try {
      entries = await readdir(currentDir, { withFileTypes: true });
   } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
   }

   for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory() && EXCLUDED_DIRS.has(entry.name)) continue;

      const fullPath = path.join(currentDir, entry.name);
      let st;
      try {
         st = await lstat(fullPath);
      } catch {
         continue;
      }
      // Skip symlinks to avoid traversing outside the workspace bind-mount
      if (st.isSymbolicLink()) continue;

      const isDir = st.isDirectory();
      if (!isDir && !st.isFile()) continue;
      if (!isDir && st.size > MAX_FILE_SIZE_BYTES) continue;

      const relPath = path.relative(wsHostRoot, fullPath).split(path.sep).join('/');
      if (!relPath) continue;

      out.set(relPath, {
         path: relPath,
         mtime: Math.floor(st.mtimeMs / 1000),
         size: st.size,
         isDir,
         inode: String(st.ino),
      });

      if (isDir) {
         await scanWorkspaceHostDir(wsHostRoot, fullPath, depth + 1, out);
      }
   }
}

const activeWorkspaceWatchers = new Map<
   string,
   { clients: Set<WebSocket>; timer: NodeJS.Timeout | null }
>();

export function stopAllTerminalWatchers(): void {
   for (const [workspaceId, entry] of activeWorkspaceWatchers.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.clients.clear();
      activeWorkspaceWatchers.delete(workspaceId);
   }
}

function hasFilesystemChanges(
   currentFiles: Map<string, TerminalWatcherEntry>,
   lastState: Map<string, TerminalWatcherEntry>
): boolean {
   if (currentFiles.size !== lastState.size) return true;
   for (const [pathKey, cur] of currentFiles) {
      const prev = lastState.get(pathKey);
      if (
         !prev ||
         prev.mtime !== cur.mtime ||
         prev.size !== cur.size ||
         prev.isDir !== cur.isDir ||
         prev.inode !== cur.inode
      ) {
         return true;
      }
   }
   return false;
}

export function startTerminalWatcher(
   ws: WebSocket,
   container: Docker.Container,
   workspaceId: string,
   _watcherTimeout: { current: NodeJS.Timeout | null }
): void {
   const existing = activeWorkspaceWatchers.get(workspaceId);
   if (existing) {
      existing.clients.add(ws);
      ws.once('close', () => {
         existing.clients.delete(ws);
         if (existing.clients.size === 0) {
            if (existing.timer) clearTimeout(existing.timer);
            activeWorkspaceWatchers.delete(workspaceId);
            logDebug('[Watcher]', `Stopped shared watcher for workspace: ${workspaceId}`);
         }
      });
      return;
   }

   logDebug('[Watcher]', `Initializing shared host bind-mount watcher for workspace: ${workspaceId}`);
   const watcherEntry = { clients: new Set<WebSocket>([ws]), timer: null as NodeJS.Timeout | null };
   activeWorkspaceWatchers.set(workspaceId, watcherEntry);

   const wsHostRoot = path.resolve(WORKSPACE_DATA_DIR, workspaceId);
   const lastState = new Map<string, TerminalWatcherEntry>();
   let isFirstScan = true;

   const pruneAndCheckAlive = (): boolean => {
      for (const client of watcherEntry.clients) {
         if (client.readyState !== WebSocket.OPEN) watcherEntry.clients.delete(client);
      }
      if (watcherEntry.clients.size === 0) {
         if (watcherEntry.timer) clearTimeout(watcherEntry.timer);
         activeWorkspaceWatchers.delete(workspaceId);
         logDebug('[Watcher]', `Stopped shared watcher for workspace: ${workspaceId}`);
         return false;
      }
      return true;
   };

   ws.once('close', () => {
      watcherEntry.clients.delete(ws);
      if (watcherEntry.clients.size === 0) {
         if (watcherEntry.timer) clearTimeout(watcherEntry.timer);
         activeWorkspaceWatchers.delete(workspaceId);
         logDebug('[Watcher]', `Stopped shared watcher for workspace: ${workspaceId}`);
      }
   });

   const runScan = async (): Promise<void> => {
      if (!pruneAndCheckAlive()) return;
      try {
         const currentFiles = new Map<string, TerminalWatcherEntry>();
         await scanWorkspaceHostDir(wsHostRoot, wsHostRoot, 1, currentFiles);

         if (isFirstScan) {
            const { fileDetails } = await getWorkspaceFilesMap(workspaceId);
            fileDetails.forEach((detail, pathKey) => {
               lastState.set(pathKey, {
                  path: pathKey,
                  mtime: currentFiles.get(pathKey)?.mtime || 0,
                  size: currentFiles.get(pathKey)?.size || 0,
                  isDir: detail.type === 'directory',
                  inode: currentFiles.get(pathKey)?.inode || '0'
               });
            });
            for (const [pathKey, entry] of currentFiles) {
               if (!lastState.has(pathKey)) lastState.set(pathKey, entry);
            }
            isFirstScan = false;
            if (pruneAndCheckAlive()) watcherEntry.timer = setTimeout(runScan, TERMINAL_CONSTANTS.WATCHER_INITIAL_DELAY_MS);
            return;
         }

         // Skip DB recursive CTE completely when the host bind-mount snapshot is unchanged
         if (!hasFilesystemChanges(currentFiles, lastState)) {
            if (pruneAndCheckAlive()) watcherEntry.timer = setTimeout(runScan, TERMINAL_CONSTANTS.WATCHER_POLL_INTERVAL_MS);
            return;
         }

         let changed = false;
         const { pathToId, fileDetails } = await getWorkspaceFilesMap(workspaceId);

         const deletedPaths = new Set<string>();
         for (const [pathKey] of lastState.entries()) {
            if (!currentFiles.has(pathKey)) deletedPaths.add(pathKey);
         }

         const addedEntries = new Map<string, TerminalWatcherEntry>();
         for (const [pathKey, current] of currentFiles.entries()) {
            if (!lastState.has(pathKey)) addedEntries.set(pathKey, current);
         }

         for (const [newPath, current] of addedEntries.entries()) {
            let renameOldPath: string | null = null;
            for (const oldPath of deletedPaths) {
               const last = lastState.get(oldPath);
               if (last && last.inode !== '0' && last.inode === current.inode) {
                  renameOldPath = oldPath;
                  break;
               }
            }

            if (renameOldPath) {
               const fileId = pathToId.get(renameOldPath);
               if (fileId) {
                  logDebug('[Watcher]', `Rename detected via inode: ${renameOldPath} -> ${newPath}`);
                  await dbRenameFile(workspaceId, fileId, newPath);
                  changed = true;
                  deletedPaths.delete(renameOldPath);
                  addedEntries.delete(newPath);
                  lastState.delete(renameOldPath);
                  lastState.set(newPath, current);
               }
            }
         }

         for (const pathKey of deletedPaths) {
            const fileId = pathToId.get(pathKey);
            const lastEntry = lastState.get(pathKey);
            if (fileId && isInWriteCooldown(workspaceId, pathKey)) {
               // Retain in lastState so the deletion is retried once write cooldown expires
               continue;
            }
            if (fileId && lastEntry && lastEntry.inode !== '0') {
               await dbDeleteFile(fileId);
               getIO()?.to(`presence-${workspaceId}`).emit('file-deleted', { fileId });
               getIO()?.to(workspaceId).emit('file-deleted', { fileId });
               logDebug('[Watcher]', `Deleted file from DB: ${pathKey}`);
               changed = true;
            }
            lastState.delete(pathKey);
         }

         const sortedEntries = [...currentFiles.entries()].sort(([aPath, aVal], [bPath, bVal]) => {
            if (aVal.isDir && !bVal.isDir) return -1;
            if (!aVal.isDir && bVal.isDir) return 1;
            return aPath.split('/').length - bPath.split('/').length || aPath.localeCompare(bPath);
         });

         for (const [pathKey, current] of sortedEntries) {
            if (addedEntries.has(pathKey)) {
               if (fileDetails.has(pathKey)) {
                  lastState.set(pathKey, current);
                  continue;
               }
               let content = '';
               if (!current.isDir && current.size > 0) {
                  await new Promise(r => setTimeout(r, 150));
                  content = await readContainerFileContent(container, workspaceId, pathKey);
               }
               const newId = await dbCreateFile(workspaceId, pathKey, current.isDir ? 'directory' : 'file', content);
               if (newId) {
                  lastState.set(pathKey, current);
                  changed = true;
               }
            } else {
               const last = lastState.get(pathKey);
               if (last && !current.isDir && (current.mtime !== last.mtime || current.size !== last.size)) {
                  const fileId = pathToId.get(pathKey);
                  if (!fileId || hasActiveYjsDoc(workspaceId, fileId) || isInWriteCooldown(workspaceId, pathKey)) {
                     lastState.set(pathKey, current);
                     continue;
                  }
                  const content = current.size > 0 ? await readContainerFileContent(container, workspaceId, pathKey) : '';
                  if (fileDetails.get(pathKey)?.content !== content) {
                     await dbUpdateFileExternal(workspaceId, fileId, content);
                     changed = true;
                  }
                  lastState.set(pathKey, current);
               }
            }
         }

         if (changed) {
            try {
               const { workspaceTreeCache } = await import('../utils/redisCache.js');
               await workspaceTreeCache.delete(workspaceId);
            } catch (cacheErr: unknown) {
               logDebug('[Watcher]', 'workspaceTreeCache delete skipped:', cacheErr instanceof Error ? cacheErr.message : String(cacheErr));
            }
            getIO()?.to(`presence-${workspaceId}`).emit('file-tree-update');
            getIO()?.to(workspaceId).emit('file-tree-update');
            getIO()?.to(`presence-${workspaceId}`).emit('tree-updated');
            getIO()?.to(workspaceId).emit('tree-updated');
         }
      } catch (err: unknown) {
         logDebug('[Watcher]', `Scan error: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (pruneAndCheckAlive()) watcherEntry.timer = setTimeout(runScan, TERMINAL_CONSTANTS.WATCHER_POLL_INTERVAL_MS);
   };

   watcherEntry.timer = setTimeout(runScan, TERMINAL_CONSTANTS.WATCHER_POLL_INTERVAL_MS);
}
