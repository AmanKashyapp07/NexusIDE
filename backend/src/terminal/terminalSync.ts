import { Writable } from 'stream';
import type Docker from 'dockerode';
import * as Y from 'yjs';
import { getPool } from '../db.js';
import { docs } from '../server.js';
import { getRunningContainer } from '../sandbox/workspaceContainer.js';
import { logCatch, logDebug, logError } from '../services/logger.service.js';
import type { WorkspaceFileDetail, WorkspaceFilesMapResult } from '../types/terminal.types.js';

const recentWrites = new Map<string, number>();
const WRITE_COOLDOWN_MS = 3000;
const npmInstallTimeouts = new Map<string, NodeJS.Timeout>();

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

async function getContainerForSync(workspaceId: string): Promise<Docker.Container | null> {
   try {
      const res = await getPool().query<{ owner_id: string }>('SELECT owner_id FROM workspaces WHERE id = $1', [workspaceId]);
      return res.rows.length ? getRunningContainer(res.rows[0]!.owner_id, workspaceId) : null;
   } catch (err: unknown) {
      logDebug('[TerminalSync]', `Container lookup failed for ${workspaceId}:`, err instanceof Error ? err.message : String(err));
      return null;
   }
}

export async function syncFileToTerminal(workspaceId: string, fileId: string, content: string): Promise<void> {
   try {
      const container = await getContainerForSync(workspaceId);
      if (!container) return;

      const pathRes = await getPool().query<{ path: string }>(
         `WITH RECURSIVE cte AS (
            SELECT id, name::text as path FROM files WHERE workspace_id = $1 AND parent_id IS NULL
            UNION ALL
            SELECT f.id, (cte.path || '/' || f.name)::text FROM files f JOIN cte ON f.parent_id = cte.id WHERE f.workspace_id = $1
         ) SELECT path FROM cte WHERE id = $2;`,
         [workspaceId, fileId]
      );
      if (!pathRes.rows.length) return;

      const filePath = pathRes.rows[0]!.path;
      const wsPath = `/workspaces/${workspaceId}`;
      const fullPath = `${wsPath}/${filePath}`;

      if (filePath.includes('..') || filePath.startsWith('/') || filePath.includes('\0')) {
         throw new Error('Directory traversal block');
      }

      const contentBase64 = Buffer.from(content, 'utf8').toString('base64');
      const dirPath = fullPath.substring(0, fullPath.lastIndexOf('/'));

      const mkdirExec = await container.exec({ Cmd: ['mkdir', '-p', dirPath] });
      await mkdirExec.start({ hijack: true, stdin: false });
      await new Promise(res => setTimeout(res, 50));

      const writeExec = await container.exec({
         Cmd: ['sh', '-c', `base64 -d > "${fullPath.replace(/"/g, '\\"')}"`],
         AttachStdin: true, AttachStdout: true, AttachStderr: true
      });
      const writeStream = await writeExec.start({ hijack: true, stdin: true });
      writeStream.end(contentBase64);

      markFileAsWritten(workspaceId, filePath);

      if (filePath === 'package.json') {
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
   const c = await getContainerForSync(wsId);
   if (c && !filePath.includes('..') && !filePath.includes('\0')) {
      const exec = await c.exec({ Cmd: ['rm', '-rf', `/workspaces/${wsId}/${filePath}`] });
      exec.start({ hijack: true, stdin: false }).catch(logCatch('[TerminalSync] rm-rf skipped:'));
   }
}

export async function syncFolderToTerminal(wsId: string, folderPath: string): Promise<void> {
   const c = await getContainerForSync(wsId);
   if (c && !folderPath.includes('..') && !folderPath.includes('\0')) {
      const exec = await c.exec({ Cmd: ['mkdir', '-p', `/workspaces/${wsId}/${folderPath}`] });
      exec.start({ hijack: true, stdin: false }).catch(logCatch('[TerminalSync] mkdir skipped:'));
   }
}

export async function getWorkspaceFilesMap(workspaceId: string): Promise<WorkspaceFilesMapResult> {
   const res = await getPool().query<{ id: string; parent_id: string | null; name: string; type: 'file' | 'directory'; content: string; path: string }>(
      `WITH RECURSIVE cte AS (
         SELECT id, parent_id, name, type, content, name::text as path FROM files WHERE workspace_id = $1 AND parent_id IS NULL
         UNION ALL
         SELECT f.id, f.parent_id, f.name, f.type, f.content, (cte.path || '/' || f.name)::text FROM files f JOIN cte ON f.parent_id = cte.id WHERE f.workspace_id = $1
      ) SELECT * FROM cte;`,
      [workspaceId]
   );
   const pathToId = new Map<string, string>();
   const idToPath = new Map<string, string>();
   const fileDetails = new Map<string, WorkspaceFileDetail>();
   res.rows.forEach(r => {
      pathToId.set(r.path, r.id);
      idToPath.set(r.id, r.path);
      fileDetails.set(r.path, { id: r.id, type: r.type, content: r.content });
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
      const res = await getPool().query<{ id: string }>(
         `INSERT INTO files (workspace_id, name, type, parent_id, language, content) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
         [workspaceId, name, type, parentId, lang, content]
      );

      if (res.rows[0]?.id && type === 'file') {
         const ydoc = new Y.Doc();
         ydoc.getText('monaco').insert(0, content);
         await getPool().query('UPDATE files SET yjs_state = $1 WHERE id = $2', [Buffer.from(Y.encodeStateAsUpdate(ydoc)), res.rows[0].id]);
         ydoc.destroy();
      }
      return res.rows[0]?.id || null;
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

   await getPool().query(
      'UPDATE files SET name = $1, parent_id = $2, language = $3 WHERE id = $4',
      [name, parentId, detectLanguage(name), fileId]
   );
}

export async function dbUpdateFileExternal(workspaceId: string, fileId: string, content: string): Promise<void> {
   if (hasActiveYjsDoc(workspaceId, fileId)) return;

   const ydoc = new Y.Doc();
   ydoc.getText('monaco').insert(0, content);
   await getPool().query('UPDATE files SET yjs_state = $1, content = $2 WHERE id = $3', [Buffer.from(Y.encodeStateAsUpdate(ydoc)), content, fileId]);
   ydoc.destroy();
}

export async function dbDeleteFile(fileId: string): Promise<void> {
   await getPool().query('DELETE FROM files WHERE id = $1', [fileId]);
}

export async function readContainerFileContent(container: Docker.Container, workspaceId: string, relativePath: string): Promise<string> {
   try {
      const exec = await container.exec({
         Cmd: ['sh', '-c', `base64 "/workspaces/${workspaceId}/${relativePath}"`],
         AttachStdout: true, AttachStderr: true
      });
      const stream = await exec.start({ hijack: true });
      return new Promise((resolve) => {
         let stdout = '';
         const stdoutW = new Writable({ write(c: Buffer, _, cb) { stdout += c.toString('utf8'); cb(); } });
         const stderrW = new Writable({ write(_, __, cb) { cb(); } });
         container.modem.demuxStream(stream, stdoutW, stderrW);
         stream.on('end', () => {
            try {
               resolve(Buffer.from(stdout.replace(/\s/g, ''), 'base64').toString('utf8'));
            } catch (decodeErr: unknown) {
               logDebug('[TerminalSync]', `Base64 decode failed for ${relativePath}:`, decodeErr instanceof Error ? decodeErr.message : String(decodeErr));
               resolve('');
            }
         });
         stream.on('error', () => resolve(''));
      });
   } catch (err: unknown) {
      logDebug('[TerminalSync]', `Container read failed for ${relativePath}:`, err instanceof Error ? err.message : String(err));
      return '';
   }
}
