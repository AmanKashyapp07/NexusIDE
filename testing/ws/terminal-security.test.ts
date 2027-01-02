import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import jwt from 'jsonwebtoken';
import { setupWebSocketServer } from '../../backend/src/services/websocketServer.service.js';
import { getJwtSecret } from '../../backend/src/config/auth.js';
import { getPool } from '../../backend/src/db.js';
import { docker } from '../../backend/src/sandbox/pool.js';
import { releaseWorkspaceContainer } from '../../backend/src/sandbox/workspaceContainer.js';

let server: http.Server;
let port = 0;
let ownerToken = '';
let viewerToken = '';
let ownerId = '';
let viewerId = '';
let workspaceId = '';
let dockerAvailable = false;

function runWsSession(wsUrl: string, actions: Array<string | { wait: number }>, tailWaitMs = 600): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let output = '';
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('Terminal WebSocket session timed out'));
    }, 20000);

    ws.on('message', (data) => {
      output += data.toString('utf8');
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ws.on('open', async () => {
      await new Promise((r) => setTimeout(r, 1200));
      for (const action of actions) {
        if (typeof action === 'object') {
          await new Promise((r) => setTimeout(r, action.wait));
        } else {
          ws.send(action);
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      await new Promise((r) => setTimeout(r, tailWaitMs));
      clearTimeout(timer);
      ws.close();
      resolve(output);
    });
  });
}

describe('Terminal WebSocket PTY Security & Control Signals', () => {
  beforeAll(async () => {
    try {
      await docker.ping();
      dockerAvailable = true;
    } catch {
      dockerAvailable = false;
    }

    server = http.createServer();
    setupWebSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;

    const pool = getPool();
    const ts = Date.now();
    const ownerRes = await pool.query<{ id: string }>(
      `INSERT INTO users (username, email) VALUES ($1, $2) RETURNING id`,
      [`term_sec_owner_${ts}`, `term_sec_owner_${ts}@test.local`]
    );
    ownerId = ownerRes.rows[0]!.id;

    const viewerRes = await pool.query<{ id: string }>(
      `INSERT INTO users (username, email) VALUES ($1, $2) RETURNING id`,
      [`term_sec_viewer_${ts}`, `term_sec_viewer_${ts}@test.local`]
    );
    viewerId = viewerRes.rows[0]!.id;

    const wsRes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (owner_id, title) VALUES ($1, $2) RETURNING id`,
      [ownerId, `term-sec-${ts}`]
    );
    workspaceId = wsRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO workspace_collaborators (workspace_id, user_id, role) VALUES ($1, $2, 'viewer')`,
      [workspaceId, viewerId]
    );

    ownerToken = jwt.sign({ id: ownerId, username: `term_sec_owner_${ts}` }, getJwtSecret());
    viewerToken = jwt.sign({ id: viewerId, username: `term_sec_viewer_${ts}` }, getJwtSecret());
  }, 20000);

  afterAll(async () => {
    if (dockerAvailable && workspaceId) {
      await releaseWorkspaceContainer(ownerId, workspaceId).catch(() => {});
      await releaseWorkspaceContainer(viewerId, workspaceId).catch(() => {});
    }
    const pool = getPool();
    if (workspaceId) await pool.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]).catch(() => {});
    if (ownerId) await pool.query('DELETE FROM users WHERE id = $1', [ownerId]).catch(() => {});
    if (viewerId) await pool.query('DELETE FROM users WHERE id = $1', [viewerId]).catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects terminal WebSocket connection without token (4401)', async () => {
    const closeCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/terminal/${workspaceId}`);
      ws.once('close', (code) => resolve(code));
      ws.once('error', reject);
    });
    expect(closeCode).toBe(4401);
  });

  it('interrupts long-running Node process on real Ctrl+C (\\x03) and returns prompt', async () => {
    if (!dockerAvailable) return;
    const output = await runWsSession(
      `ws://127.0.0.1:${port}/terminal/${workspaceId}?token=${ownerToken}`,
      [
        'node -e "setTimeout(() => console.log(\'NEVER_REACHED\'), 15000)"\r',
        { wait: 1000 },
        '\x03',
        { wait: 500 },
        'echo AFTER_CTRL_C_OK\r',
      ],
      800
    );
    expect(output).toContain('^C');
    expect(output).toContain('AFTER_CTRL_C_OK');
    expect(output).not.toContain('\r\nNEVER_REACHED\r\n');
  }, 30000);

  it('restricts Viewer shell to read-only allowlist (blocks node, rm, touch, cd /)', async () => {
    if (!dockerAvailable) return;
    const output = await runWsSession(
      `ws://127.0.0.1:${port}/terminal/${workspaceId}?token=${viewerToken}`,
      [
        'node -v\r',
        'rm -f test\r',
        'touch v_blocked_file\r',
        'cd /\r',
        'ls\r',
      ],
      800
    );
    expect(output).toMatch(/node: command not found/i);
    expect(output).toMatch(/rm: command not found/i);
    expect(output).toMatch(/touch: command not found/i);
    expect(output).toMatch(/cd: restricted/i);
    expect(output).not.toMatch(/\bv20\.\d+\.\d+\b/);
  }, 30000);
});
