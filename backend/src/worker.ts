/**
 * Purpose: Standalone background worker entrypoint for NexusIDE (`WORKER_MODE=worker`).
 * Runs Redis write-behind flushing and CAS Merkle garbage collection / cleanup cron
 * isolated from the HTTP/WebSocket event loop.
 */

import './disable-logs.js';
import dotenv from 'dotenv';
dotenv.config();

import { getPool } from './db.js';
import { crdtWriteBehindService } from './services/crdtWriteBehind.service.js';
import { cleanupCronService } from './services/cleanupCron.service.js';
import { log } from './services/logger.service.js';

async function startWorker(): Promise<void> {
   log('⚙️  WORKER', 'Starting isolated NexusIDE background worker process...');
   await getPool().query('SELECT NOW()');
   log('⚙️  WORKER', '✅ PostgreSQL connected');

   crdtWriteBehindService.startWriteBehindWorker(1000);
   cleanupCronService.startScheduledCron();
   log('⚙️  WORKER', '✅ Write-behind flusher (1s) and CAS GC cron active');
}

const shutdown = async (): Promise<void> => {
   log('⚙️  WORKER', 'Draining pending CRDT buffers before exit...');
   crdtWriteBehindService.stopWriteBehindWorker();
   await crdtWriteBehindService.flushAllDirtyBuffers().catch(() => {});
   await getPool().end().catch(() => {});
   process.exit(0);
};

process.on('SIGINT', () => { shutdown().catch(() => {}); });
process.on('SIGTERM', () => { shutdown().catch(() => {}); });

startWorker().catch((err) => {
   console.error('Worker boot failed:', err);
   process.exit(1);
});
