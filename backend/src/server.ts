/**
 * Purpose: Main application entry point for the NexusIDE backend server.
 * High-Level Architecture: Operates as an HTTP/REST server (Express) and WebSockets/Socket.IO broker, orchestrating live collaboration, proxying, container pool warming, and database connection verification.
 * Primary Trade-offs: Decoupled transport layers (Socket.IO for ephemeral presence/cursor sync, Raw WebSockets for Yjs CRDTs & PTY streams) to isolate real-time state machine overhead from low-latency event channels.
 * Complexity: O(1) boot and routing overhead per connection request.
 */

import './disable-logs.js';
import dotenv from 'dotenv';
dotenv.config();
import { initSentry } from './config/sentry.js';
initSentry();

import express from 'express';
import http from 'http';
import cors from 'cors';
import compression from 'compression';
import { Server as SocketIOServer } from 'socket.io';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from './config/auth.js';

import workspaceRoutes from './routes/workspace.js';
import authRoutes from './routes/auth.js';
import metricsRoutes from './routes/metrics.routes.js';
import { requireAuth } from './middleware/auth.js';
import { errorHandler } from './middleware/errorHandler.js';
import { setIO } from './socket.js';
import { getPool } from './db.js';
import { warmPoolManager } from './sandbox/pool.js';
import { cleanupAllWorkspaceContainers } from './sandbox/workspaceContainer.js';
import { stopAllTerminalWatchers } from './terminal/terminalWatcher.js';
import { clearPendingNpmInstalls } from './terminal/terminalSync.js';
import { stopRedisStatsInterval } from './utils/redisCache.js';
import { stopYjsCacheStatsInterval } from './utils/yjsCache.js';
import { getDocsMap } from './docsRegistry.js';
import { log, logError, logWarn } from './services/logger.service.js';
import { setupSocketPresenceHandlers } from './services/socketPresence.service.js';
import { setupWebSocketServer } from './services/websocketServer.service.js';
import { initializeRedisCollaborationMesh } from './services/redisAdapter.service.js';
import { crdtWriteBehindService } from './services/crdtWriteBehind.service.js';
import { cleanupCronService } from './services/cleanupCron.service.js';
import { eventLoopMonitorService } from './services/eventLoopMonitor.service.js';
import { featureFlags } from './config/featureFlags.js';

// =============================================================================
// EXPRESS APPLICATION INITIALIZATION & MIDDLEWARE SETUP
// =============================================================================

// INTENT: Initialize Express server instance with production-grade middleware.
// WHY: Middlewares handle cross-origin resource sharing, payload compression, and authentication pre-flighting.
// INTERVIEW NOTES: Compression level 6 strikes an optimal CPU-to-bandwidth trade-off for text-heavy JSON payloads.
const app = express();
app.use(cors());

// INTENT: Configure response compression in production (bypassed locally to reduce overhead).
if (process.env.NODE_ENV === 'production') {
   app.use(compression({
      level: 6,
      threshold: 256,
      filter: (req: unknown, res: unknown) => {
         const expressReq = req as { headers?: Record<string, string> };
         if (expressReq.headers?.['upgrade']) return false;
         return compression.filter(req as express.Request, res as express.Response);
      }
   }));
}
app.use(express.json());

// INTENT: Reverse-proxy asset redirection for sandbox preview URLs.
// WHY: Allows relative asset fetches within embedded preview iFrames to route back to the sandbox host container port.
// EDGE CASE: Preserves target port tokens (e.g. /preview/5173/) and original query parameters.
app.use((req, res, next) => {
   if (req.path.startsWith('/api/workspace')) return next();
   const referer = req.headers.referer;
   if (referer) {
      const match = referer.match(/\/api\/workspace\/([^\/]+)\/preview([\/:-](port[\/:-])?\d{2,5})?/i);
      if (match) {
         const wsId = match[1];
         const portToken = match[2] || '';
         const prefix = referer.includes('/ide/') ? '/ide' : '';
         return res.redirect(`${prefix}/api/workspace/${wsId}/preview${portToken}${req.originalUrl}`);
      }
   }
   next();
});

// =============================================================================
// REST API ROUTE REGISTRATION
// =============================================================================

// INTENT: Mount authentication, workspace resource controllers, and observability endpoints.
// WHY: Isolates unauthenticated OAuth/login routes from JWT-protected workspace resources.
app.use(['/auth', '/api/auth', '/ide/api/auth'], authRoutes);
app.use(['/workspace', '/api/workspace', '/ide/api/workspace'], requireAuth, workspaceRoutes);
app.use(['/metrics', '/api/metrics', '/ide/api/metrics'], metricsRoutes);

// Centralized Express error handler (must follow route registrations)
app.use(errorHandler);

// =============================================================================
// HTTP & WEBSOCKET SERVER CREATION & ROUTING SETUP
// =============================================================================

// INTENT: Create shared underlying Node.js HTTP server.
// WHY: Allows Express REST routes and raw WebSocket upgrade listeners to share a single TCP port.
// INTERVIEW NOTES: Single-port multiplexing simplifies firewall rules and reverse proxy deployments (Nginx/Traefik).
const server = http.createServer(app);
const docs = getDocsMap();

// INTENT: Attach raw WebSocket server handlers for Yjs CRDTs and terminal PTY connections.
setupWebSocketServer(server);

// =============================================================================
// SOCKET.IO REAL-TIME PRESENCE CHANNEL SETUP
// =============================================================================

// INTENT: Initialize Socket.IO instance for lightweight, low-latency awareness & presence events.
// WHY: Socket.IO handles automatic fallback, reconnection buffering, and room broadcast channels for user cursors and file tree updates.
const io = new SocketIOServer(server, { cors: { origin: '*', methods: ['GET', 'POST'] } });
setIO(io);

// INTENT: Enforce JWT authentication on incoming Socket.IO handshake packets.
// WHY: Prevents unauthorized clients from joining presence channels or sniffing user active status.
// EDGE CASE: Invalid tokens immediately reject socket connection with an authentication error prior to socket listener attachment.
io.use((socket, next) => {
   try {
      socket.data.user = jwt.verify(socket.handshake.auth.token as string, getJwtSecret());
      next();
   } catch (err: unknown) {
      logWarn('[SocketIO Auth]', 'Rejected connection:', err instanceof Error ? err.message : String(err));
      next(new Error('Auth error'));
   }
});

io.on('connection', (socket) => {
   setupSocketPresenceHandlers(io, socket);
});

// =============================================================================
// SERVER BOOTSTRAPPING & PROCESS LIFECYCLE MANAGEMENT
// =============================================================================

// INTENT: Bootstrap HTTP server, verify database connectivity, and pre-warm container sandbox pools.
// WHY: Async pre-warming container pools during server boot eliminates cold-start latency for the first user workspace allocation.
// INTERVIEW NOTES: Non-blocking boot cycle guarantees fast server readiness; pool initialization occurs in background promises.
const PORT = process.env.PORT || 4000;

if (process.env.NODE_ENV !== 'test') {
   getJwtSecret(); // Fail fast in production if JWT_SECRET is unset
   server.listen(PORT, () => {
      log('🚀 BOOT', `Server listening on port ${PORT} (DEMO_LIGHT=${featureFlags.isDemoLight}, WORKER_MODE=${featureFlags.workerMode})`);

      // Observability & cluster workers (disabled in DEMO_LIGHT unless explicitly enabled)
      if (featureFlags.enableMetrics) {
         eventLoopMonitorService.start(5000);
      }

      initializeRedisCollaborationMesh();

      if (featureFlags.enableWriteBehind && featureFlags.workerMode !== 'api') {
         crdtWriteBehindService.startWriteBehindWorker(1000);
      }

      if (featureFlags.enableMerkleCompaction && featureFlags.workerMode !== 'api') {
         cleanupCronService.startScheduledCron();
      }

      if (featureFlags.enableWarmPool) {
         warmPoolManager.initializePools().catch((err: unknown) => {
            logWarn('[BOOT]', 'Warm pool initialization failed:', err instanceof Error ? err.message : String(err));
         });
      } else {
         warmPoolManager.cleanupOrphanedContainers().catch((err: unknown) => {
            logWarn('[BOOT]', 'Orphan container cleanup skipped:', err instanceof Error ? err.message : String(err));
         });
         log('🚀 BOOT', '⏭️  [WarmPool] Skipped eager pool pre-warming (DEMO_LIGHT=true)');
      }

      getPool().query('SELECT NOW()', (err) => {
         log('🚀 BOOT', err ? '❌ DB Connection Failed' : '✅ DB Connected');
      });
   });
}

// INTENT: Execute graceful shutdown sequence upon process termination signals (SIGINT/SIGTERM).
// WHY: Prevents container leaks, tears down active Docker containers, flushes Redis write-behind buffers, and flushes database pool handles cleanly.
const gracefulShutdown = async (): Promise<void> => {
   if (process.env.NODE_ENV !== 'test') {
      stopAllTerminalWatchers();
      clearPendingNpmInstalls();
      stopRedisStatsInterval();
      stopYjsCacheStatsInterval();
      if (featureFlags.workerMode !== 'api') {
         crdtWriteBehindService.stopWriteBehindWorker();
      }
      await Promise.all([
         featureFlags.workerMode !== 'api'
            ? crdtWriteBehindService.flushAllDirtyBuffers().catch((err: unknown) => logError('[Shutdown]', 'Write-behind flush failed:', err instanceof Error ? err.message : String(err)))
            : Promise.resolve(),
         warmPoolManager.cleanup().catch((err: unknown) => logError('[Shutdown]', 'Warm pool cleanup failed:', err instanceof Error ? err.message : String(err))),
         cleanupAllWorkspaceContainers().catch((err: unknown) => logError('[Shutdown]', 'Workspace container cleanup failed:', err instanceof Error ? err.message : String(err)))
      ]);
      process.exit(0);
   }
};
process.on('SIGINT', () => { gracefulShutdown().catch((err: unknown) => logError('[Shutdown]', 'SIGINT failure:', err instanceof Error ? err.message : String(err))); });
process.on('SIGTERM', () => { gracefulShutdown().catch((err: unknown) => logError('[Shutdown]', 'SIGTERM failure:', err instanceof Error ? err.message : String(err))); });

export { app, server, docs };