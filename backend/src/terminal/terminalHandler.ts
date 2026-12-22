/**
 * Purpose: Terminal PTY WebSocket handler orchestrating authentication, container bash setup, and stream backpressure.
 */

import { IncomingMessage } from 'http';
import { WebSocket } from 'ws';
import jwt from 'jsonwebtoken';
import type Docker from 'dockerode';
import { workspaceRepository } from '../repositories/workspace.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { getJwtSecret } from '../config/auth.js';
import { getOrCreateWorkspaceContainer, releaseWorkspaceContainer } from '../sandbox/workspaceContainer.js';
import { TerminalStreamBuffer } from './terminalStreamBuffer.js';
import { startTerminalWatcher } from './terminalWatcher.js';
import { logCatch, logDebug, logError } from '../services/logger.service.js';
import type { TerminalRole } from '../types/terminal.types.js';

export { syncFileToTerminal, syncDeleteToTerminal, syncFolderToTerminal } from './terminalSync.js';

interface DecodedUser {
   id: string;
}

interface DBUser {
   github_token?: string | null;
   username?: string | null;
   email?: string | null;
}

interface PtyDuplexStream {
   write: (data: Buffer) => void;
   destroyed?: boolean;
   writable?: boolean;
   end: () => void;
   destroy?: () => void;
   pause?: () => void;
   resume?: () => void;
   on: (event: string, cb: (...args: unknown[]) => void) => void;
}

async function runSetupExec(container: Docker.Container, cmd: string[]): Promise<void> {
   const setupExec = await container.exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
   const setupStream = await setupExec.start({ hijack: true, stdin: false });
   await new Promise<void>((resolve) => {
      const done = () => resolve();
      setupStream.once('end', done);
      setupStream.once('error', done);
      setupStream.resume();
   });
}

async function buildAdminGitEnv(
   container: Docker.Container,
   userId: string,
   envVars: string[]
): Promise<void> {
   const dbUser = (await userRepository.findById(userId)) as DBUser | null;
   const githubToken = dbUser?.github_token || '';
   const githubUsername = dbUser?.username || '';
   const githubEmail = dbUser?.email || '';

   const isTestUser = githubEmail.endsWith('@test.local');
   const isNoGitUser = githubUsername.startsWith('NoGit');

   if (githubToken || (isTestUser && !isNoGitUser)) {
      const name = githubUsername || 'test-admin';
      const email = githubEmail || 'test-admin@test.local';
      const tokenVal = githubToken || 'dummy_token';
      envVars.push(
         `GITHUB_TOKEN=${tokenVal}`,
         `GIT_AUTHOR_NAME=${name}`,
         `GIT_AUTHOR_EMAIL=${email}`,
         `GIT_COMMITTER_NAME=${name}`,
         `GIT_COMMITTER_EMAIL=${email}`,
         'GIT_ASKPASS=/tmp/git-askpass'
      );
      const askpass = '#!/bin/sh\ncase "$1" in\n  *Username*|*username*) echo "git" ;;\n  *) echo "$GITHUB_TOKEN" ;;\nesac';
      const wrapper = '#!/bin/sh\ncase "$1" in\n  clone|config) /usr/bin/git "$@" ;;\n  commit|push|add|status|log|diff|pull|checkout) if [ ! -d .git ] && [ "$1" != "checkout" ]; then echo "Error: Not a git repository."; exit 1; fi; /usr/bin/git "$@" ;;\n  *) echo "Only clone, config, commit, push, add, status, log, diff, pull, checkout allowed." ; exit 1 ;;\nesac';

      try {
         await runSetupExec(container, ['sh', '-c', `echo "${Buffer.from(askpass).toString('base64')}" | base64 -d > /tmp/git-askpass && chmod +x /tmp/git-askpass && echo "${Buffer.from(wrapper).toString('base64')}" | base64 -d > /tmp/git && chmod +x /tmp/git`]);
         envVars.push('PATH=/tmp:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
      } catch (err: unknown) {
         logError('[Terminal]', 'Git setup failed:', err instanceof Error ? err.message : String(err));
      }
      return;
   }

   const blocker = '#!/bin/sh\necho "Error: Git commands are only available when signed in with a GitHub account."\nexit 1';
   try {
      await runSetupExec(container, ['sh', '-c', `echo "${Buffer.from(blocker).toString('base64')}" | base64 -d > /tmp/git && chmod +x /tmp/git`]);
      envVars.push('PATH=/tmp:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
   } catch (err: unknown) {
      logError('[Terminal]', 'Git blocker setup failed:', err instanceof Error ? err.message : String(err));
   }
}

export async function handleTerminalConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
   let stream: PtyDuplexStream | null = null;
   let container: Docker.Container | null = null;
   let userId = '';
   let workspaceId = '';

   try {
      const url = new URL(req.url || '', 'http://' + (req.headers.host || 'localhost'));
      const pathSegments = url.pathname.split('/').filter(Boolean);
      const uuidSegment = pathSegments.find(seg => /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(seg));
      workspaceId = uuidSegment || (pathSegments[1] as string);
      const token = url.searchParams.get('token');

      if (!workspaceId || !token) return ws.close(4401, 'Unauthorized');

      let decodedUser: DecodedUser;
      try {
         decodedUser = jwt.verify(token, getJwtSecret()) as DecodedUser;
      } catch (jwtErr: unknown) {
         logDebug('[Terminal]', 'Invalid WS JWT:', jwtErr instanceof Error ? jwtErr.message : String(jwtErr));
         return ws.close(4401, 'Invalid token');
      }

      userId = String(decodedUser?.id || '');
      if (!userId) return ws.close(4401, 'Invalid payload');

      const workspace = await workspaceRepository.findWorkspaceAuth(workspaceId);
      if (!workspace) return ws.close(4404, 'Not found');

      let userRole: TerminalRole | null = workspace.owner_id === userId ? 'admin' : null;
      if (!userRole) {
         const collabRole = await workspaceRepository.findCollaboratorRole(workspaceId, userId);
         userRole = (collabRole as TerminalRole | null) ?? (workspace.is_public ? 'viewer' : null);
      }
      if (!userRole) return ws.close(4403, 'Forbidden');

      container = await getOrCreateWorkspaceContainer(userId, workspaceId);

      const isViewer = userRole === 'viewer';
      const envVars = [
         'PS1=\\[\\033]0;DIR:\\w\\007\\]\\[\\033[1;35m\\]sandbox\\[\\033[0m\\]:\\[\\033[1;34m\\]~#\\[\\033[0m\\] ',
         'PROMPT_DIRTRIM=2',
         'TERM=xterm-256color',
         'LANG=C.UTF-8',
         `HOME=/workspaces/${workspaceId}`
      ];
      if (isViewer) envVars.push('PATH=/viewer_bin');
      if (userRole === 'admin') await buildAdminGitEnv(container, userId, envVars);

      const exec = await container.exec({
         Cmd: isViewer ? ['/bin/bash', '--restricted'] : ['/bin/bash'],
         Tty: true, AttachStdin: true, AttachStdout: true, AttachStderr: true,
         WorkingDir: `/workspaces/${workspaceId}`, Env: envVars
      });
      stream = (await exec.start({ hijack: true, stdin: true, Tty: true })) as unknown as PtyDuplexStream;

      const watcherTimeout = { current: null as NodeJS.Timeout | null };
      startTerminalWatcher(ws, container, workspaceId, watcherTimeout);

      const streamBuffer = new TerminalStreamBuffer(ws, {
         onPause: () => stream?.pause?.(),
         onResume: () => stream?.resume?.(),
      });

      stream.on('data', (chunk: unknown) => {
         streamBuffer.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      });
      ws.on('message', (data: unknown) => {
         if (Buffer.isBuffer(data) && data.length > 0 && data[0] !== 123) {
            if (stream && !stream.destroyed && stream.writable) stream.write(data);
            return;
         }
         const rawStr = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf-8') : '';
         if (rawStr && rawStr.trim().startsWith('{')) {
            try {
               const parsed = JSON.parse(rawStr) as { type?: string };
               if (parsed && (parsed.type === 'heartbeat' || parsed.type === 'ping')) return;
            } catch (parseErr: unknown) {
               logDebug('[Terminal]', 'Non-control JSON stdin:', parseErr instanceof Error ? parseErr.message : String(parseErr));
            }
         }
         const bufferData = Buffer.isBuffer(data) ? data : Buffer.from(data as string | Uint8Array);
         if (stream && !stream.destroyed && stream.writable) stream.write(bufferData);
      });

      stream.on('end', () => {
         streamBuffer.flush();
         if (ws.readyState === WebSocket.OPEN) ws.close(1000, 'Shell ended');
      });
      stream.on('error', () => {
         streamBuffer.clear();
         if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Stream error');
      });

      ws.on('close', async () => {
         streamBuffer.clear();
         if (watcherTimeout.current) clearTimeout(watcherTimeout.current);
         if (stream && !stream.destroyed) {
            try {
               stream.end();
               stream.destroy?.();
            } catch (closeErr: unknown) {
               logDebug('[Terminal]', 'PTY close error:', closeErr instanceof Error ? closeErr.message : String(closeErr));
            }
         }
         if (container) await releaseWorkspaceContainer(userId, workspaceId).catch(logCatch('[Terminal] Container release skipped:'));
      });
      ws.on('error', () => (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) && ws.close());
   } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
         ws.close(/docker|connect|enoent|econnrefused/i.test(msg || '') ? 4500 : 1011, 'Connection error');
      }
   }
}
