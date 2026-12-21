import { WebSocket } from 'ws';
import type Docker from 'dockerode';
import { Writable } from 'stream';
import { getIO } from '../socket.js';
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

const MAX_FILE_SIZE_BYTES = 1 * 1024 * 1024;
const EXCLUDED_DIRS = ['node_modules', '.git', '.next', 'dist', 'build', '.cache', '__pycache__', '.venv', 'venv'];

export function startTerminalWatcher(
   ws: WebSocket,
   container: Docker.Container,
   workspaceId: string,
   watcherTimeout: { current: NodeJS.Timeout | null }
): void {
   logDebug('[Watcher]', `Initializing watcher for workspace: ${workspaceId}`);
   const lastState = new Map<string, TerminalWatcherEntry>();
   let isFirstScan = true;

   const runScan = async (): Promise<void> => {
      if (ws.readyState !== WebSocket.OPEN) {
         logDebug('[Watcher]', `WebSocket closed for workspace: ${workspaceId}`);
         return;
      }
      try {
         const wsPath = `/workspaces/${workspaceId}`;
         const pruneArgs = EXCLUDED_DIRS.flatMap(dir => ['-name', dir, '-prune', '-o']);
         const findCmd = [
            'find', wsPath, '-mindepth', '1', '-maxdepth', '5',
            ...pruneArgs,
            '-exec', 'stat', '-c', '%Y %s %F %i %n', '{}', ';'
         ];

         const stream = await (await container.exec({ Cmd: findCmd, AttachStdout: true, AttachStderr: true })).start({ hijack: true });
         const rawOutput = await new Promise<string>((res) => {
            let out = '';
            const w = new Writable({ write(c: Buffer, _, cb) { out += c.toString(); cb(); } });
            const errW = new Writable({ write(_, __, cb) { cb(); } });
            container.modem.demuxStream(stream, w, errW);
            stream.on('end', () => res(out));
            stream.on('error', () => res(''));
         });

         const currentFiles = new Map<string, TerminalWatcherEntry>();
         const wsPathPrefix = `${wsPath}/`;

         rawOutput.replace(/\r/g, '').split('\n').forEach(line => {
            const match = line.match(/^(\d+)\s+(\d+)\s+(.*?)\s+(\d+)\s+(\/workspaces\/.*)$/);
            if (match && match[5]?.startsWith(wsPathPrefix)) {
               const relPath = match[5].substring(wsPathPrefix.length).trim();
               if (!relPath || relPath.startsWith('.') || relPath.includes('/.')) return;
               const size = parseInt(match[2]!, 10);
               const isDir = match[3]!.includes('directory');
               const inode = match[4]!;
               if (!isDir && size > MAX_FILE_SIZE_BYTES) return;
               currentFiles.set(relPath, { path: relPath, mtime: parseInt(match[1]!, 10), size, isDir, inode });
            }
         });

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
            if (ws.readyState === WebSocket.OPEN) watcherTimeout.current = setTimeout(runScan, 3000);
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
            if (fileId && !hasActiveYjsDoc(workspaceId, fileId)) {
               await dbDeleteFile(fileId);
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
                  await new Promise(r => setTimeout(r, 300));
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

      if (ws.readyState === WebSocket.OPEN) watcherTimeout.current = setTimeout(runScan, 1500);
   };

   watcherTimeout.current = setTimeout(runScan, 1500);
}
