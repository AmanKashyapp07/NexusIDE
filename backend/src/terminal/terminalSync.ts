import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import * as path from 'path';
import type Docker from 'dockerode';
import * as Y from 'yjs';
import { fileRepository } from '../repositories/file.repository.js';
import { docs } from '../server.js';
import { WORKSPACE_DATA_DIR } from '../sandbox/pool.js';
import { getRunningContainerRefByWorkspaceId } from '../sandbox/workspaceContainer.js';
import { TERMINAL_CONSTANTS } from '../config/constants.js';
import { logDebug, logError } from '../services/logger.service.js';
import {
   assertNoSymlinkEscape,
   resolveSafeWorkspacePath as resolveWorkspacePathWithBase
} from '../utils/workspacePath.js';
import type { WorkspaceFileDetail, WorkspaceFilesMapResult } from '../types/terminal.types.js';

const recentWrites = new Map<string, number>();
const filePathCache = new Map<string, string>();
const WRITE_COOLDOWN_MS = TERMINAL_CONSTANTS.WRITE_COOLDOWN_MS;
const MAX_PATH_CACHE_SIZE = TERMINAL_CONSTANTS.MAX_PATH_CACHE_SIZE;
const npmInstallTimeouts = new Map<string, NodeJS.Timeout>();

export function clearPendingNpmInstalls(): void {
   for (const timeout of npmInstallTimeouts.values()) {
      clearTimeout(timeout);
   }
   npmInstallTimeouts.clear();
}

export function invalidateFilePathCache(workspaceId: string, fileId?: string): void {
   if (fileId) {
      filePathCache.delete(`${workspaceId}:${fileId}`);
      return;
   }
   const prefix = `${workspaceId}:`;
   for (const key of filePathCache.keys()) {
      if (key.startsWith(prefix)) filePathCache.delete(key);
   }
}

export function resolveSafeWorkspacePath(
   workspaceId: string,
   relativePath: string,
   baseDir: string = WORKSPACE_DATA_DIR
): string {
   return resolveWorkspacePathWithBase(workspaceId, relativePath, baseDir);
}

export function markFileAsWritten(workspaceId: string, relativePath: string): void {
   recentWrites.set(`${workspaceId}/${relativePath}`, Date.now());
}

export function isInWriteCooldown(workspaceId: string, relativePath: string): boolean {
   const key = `${workspaceId}/${relativePath}`;
   const writeTime = recentWrites.get(key);
   if (!writeTime) return false;
   if (Date.now() - writeTime < WRITE_COOLDOWN_MS) return true;
   recentWrites.delete(key);
   return false;
}

export function hasActiveYjsDoc(workspaceId: string, fileId: string): boolean {
   const docName = `${workspaceId}-${fileId}`;
   return !!(docs && docs.has(docName));
}

function getContainerForSync(workspaceId: string): Docker.Container | null {
   return getRunningContainerRefByWorkspaceId(workspaceId)?.container ?? null;
}

async function resolveFilePathCached(workspaceId: string, fileId: string): Promise<string | null> {
   const cacheKey = `${workspaceId}:${fileId}`;
   const cached = filePathCache.get(cacheKey);
   if (cached) return cached;

   const resolvedPath = await fileRepository.findFilePath(workspaceId, fileId);
   if (!resolvedPath) return null;
   if (filePathCache.size >= MAX_PATH_CACHE_SIZE) {
      const oldestKey = filePathCache.keys().next().value;
      if (oldestKey) filePathCache.delete(oldestKey);
   }
   filePathCache.set(cacheKey, resolvedPath);
   return resolvedPath;
}

export async function syncFileToTerminal(workspaceId: string, fileId: string, content: string): Promise<void> {
   try {
      const container = getContainerForSync(workspaceId);
      if (!container) return;

      const filePath = await resolveFilePathCached(workspaceId, fileId);
      if (!filePath) return;

      const wsHostRoot = path.resolve(WORKSPACE_DATA_DIR, workspaceId);
      const fullHostPath = resolveSafeWorkspacePath(workspaceId, filePath);

      await mkdir(wsHostRoot, { recursive: true });
      await assertNoSymlinkEscape(wsHostRoot, fullHostPath);
      await mkdir(path.dirname(fullHostPath), { recursive: true });
      await writeFile(fullHostPath, content, 'utf8');

      markFileAsWritten(workspaceId, filePath);

      if (filePath === 'package.json') {
         const wsPath = `/workspaces/${workspaceId}`;
         const existingTimeout = npmInstallTimeouts.get(workspaceId);
         if (existingTimeout) clearTimeout(existingTimeout);
         npmInstallTimeouts.set(workspaceId, setTimeout(async () => {
            try {
               const exec = await container.exec({ Cmd: ['sh', '-c', `cd ${wsPath} && npm install`] });
               await exec.start({ Detach: true, hijack: false });
            } catch (err: unknown) {
               logDebug('[TerminalSync]', 'Auto npm install skipped:', err instanceof Error ? err.message : String(err));
            }
         }, 2000));
      }
   } catch (err: unknown) {
      logError('[TerminalSync]', 'Sync failed:', err instanceof Error ? err.message : String(err));
   }
}

export async function syncDeleteToTerminal(wsId: string, filePath: string): Promise<void> {
   const c = getContainerForSync(wsId);
   if (!c) return;
   try {
      const wsHostRoot = path.resolve(WORKSPACE_DATA_DIR, wsId);
      const fullHostPath = resolveSafeWorkspacePath(wsId, filePath);
      await mkdir(wsHostRoot, { recursive: true });
      await assertNoSymlinkEscape(wsHostRoot, fullHostPath);
      await rm(fullHostPath, { recursive: true, force: true });
      // Invalidate any cached paths under this workspace that match the deleted file/folder
      const prefix = `${wsId}:`;
      for (const [key, val] of filePathCache.entries()) {
         if (key.startsWith(prefix) && (val === filePath || val.startsWith(`${filePath}/`))) {
            filePathCache.delete(key);
         }
      }
   } catch (err: unknown) {
      logDebug('[TerminalSync]', 'rm skipped:', err instanceof Error ? err.message : String(err));
   }
}

export async function syncFolderToTerminal(wsId: string, folderPath: string): Promise<void> {
   const c = getContainerForSync(wsId);
   if (!c) return;
   try {
      const wsHostRoot = path.resolve(WORKSPACE_DATA_DIR, wsId);
      const fullHostPath = resolveSafeWorkspacePath(wsId, folderPath);
      await mkdir(wsHostRoot, { recursive: true });
      await assertNoSymlinkEscape(wsHostRoot, fullHostPath);
      await mkdir(fullHostPath, { recursive: true });
   } catch (err: unknown) {
      logDebug('[TerminalSync]', 'mkdir skipped:', err instanceof Error ? err.message : String(err));
   }
}

export async function getWorkspaceFilesMap(workspaceId: string): Promise<WorkspaceFilesMapResult> {
   const rows = await fileRepository.getFlattenedFilePaths(workspaceId);
   const pathToId = new Map<string, string>();
   const idToPath = new Map<string, string>();
   const fileDetails = new Map<string, WorkspaceFileDetail>();
   rows.forEach(r => {
      pathToId.set(r.path, r.id);
      idToPath.set(r.id, r.path);
      fileDetails.set(r.path, { id: r.id, type: r.type || 'file', content: r.content ?? '' });
   });
   return { pathToId, idToPath, fileDetails };
}

function detectLanguage(name: string): string {
   if (/\.(js|ts|tsx|jsx|mjs)$/.test(name)) return 'javascript';
   if (/\.py$/.test(name)) return 'python';
   if (/\.cpp$/.test(name)) return 'cpp';
   if (/\.c$/.test(name)) return 'c';
   if (/\.html$/.test(name)) return 'html';
   if (/\.css$/.test(name)) return 'css';
   if (/\.java$/.test(name)) return 'java';
   if (/\.json$/.test(name)) return 'json';
   if (/\.md$/.test(name)) return 'markdown';
   return 'text';
}

export async function dbCreateFile(workspaceId: string, relativePath: string, type: 'file' | 'directory', content = ''): Promise<string | null> {
   const parts = relativePath.split('/');
   const name = parts.pop() || '';
   const parentPath = parts.join('/');
   let parentId: string | null = null;
   if (parentPath) {
      const map = await getWorkspaceFilesMap(workspaceId);
      parentId = map.pathToId.get(parentPath) || null;
      if (!parentId) {
         parentId = await dbCreateFile(workspaceId, parentPath, 'directory', '') || null;
      }
   }
   const lang = type === 'file' ? detectLanguage(name) : null;

   try {
      let yjsState: Buffer | null = null;
      if (type === 'file') {
         const ydoc = new Y.Doc();
         ydoc.getText('monaco').insert(0, content);
         yjsState = Buffer.from(Y.encodeStateAsUpdate(ydoc));
         ydoc.destroy();
      }
      const inserted = await fileRepository.insertFile(workspaceId, name, type, parentId, lang, content, yjsState);
      return inserted.id || null;
   } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (pgErr.code === '23505') {
         const existing = await getWorkspaceFilesMap(workspaceId);
         return existing.pathToId.get(relativePath) || null;
      }
      throw err;
   }
}

export async function dbRenameFile(workspaceId: string, fileId: string, newRelativePath: string): Promise<void> {
   const parts = newRelativePath.split('/');
   const name = parts.pop() || '';
   const parentPath = parts.join('/');
   let parentId: string | null = null;

   if (parentPath) {
      const map = await getWorkspaceFilesMap(workspaceId);
      parentId = map.pathToId.get(parentPath) || null;
      if (!parentId) {
         parentId = await dbCreateFile(workspaceId, parentPath, 'directory', '') || null;
      }
   }

   await fileRepository.updateFileMetadata(fileId, name, parentId, detectLanguage(name), workspaceId);
   invalidateFilePathCache(workspaceId, fileId);
}

export async function dbUpdateFileExternal(workspaceId: string, fileId: string, content: string): Promise<void> {
   if (hasActiveYjsDoc(workspaceId, fileId)) return;

   const ydoc = new Y.Doc();
   ydoc.getText('monaco').insert(0, content);
   const yjsState = Buffer.from(Y.encodeStateAsUpdate(ydoc));
   ydoc.destroy();
   await fileRepository.updateFileAndYjsState(fileId, content, yjsState, '{}');
}

export async function dbDeleteFile(fileId: string): Promise<void> {
   await fileRepository.deleteFile(fileId);
   for (const key of filePathCache.keys()) {
      if (key.endsWith(`:${fileId}`)) filePathCache.delete(key);
   }
}

export async function readContainerFileContent(_container: Docker.Container, workspaceId: string, relativePath: string): Promise<string> {
   try {
      const wsHostRoot = path.resolve(WORKSPACE_DATA_DIR, workspaceId);
      const fullHostPath = resolveSafeWorkspacePath(workspaceId, relativePath);
      await assertNoSymlinkEscape(wsHostRoot, fullHostPath);
      return await readFile(fullHostPath, 'utf8');
   } catch (err: unknown) {
      logDebug('[TerminalSync]', `Host bind-mount read failed for ${relativePath}:`, err instanceof Error ? err.message : String(err));
      return '';
   }
}
