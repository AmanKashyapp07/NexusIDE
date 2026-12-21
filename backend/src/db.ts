import dotenv from 'dotenv';
dotenv.config();
import { Pool } from 'pg';
import { logDebug, logError, logWarn } from './services/logger.service.js';

let pool: Pool | null = null;

export async function ensureDatabaseIndexes(targetPool: Pool): Promise<void> {
   try {
      await targetPool.query(`
         CREATE INDEX IF NOT EXISTS idx_files_tree ON files (workspace_id, parent_id, type DESC, name ASC);
         CREATE INDEX IF NOT EXISTS idx_files_id_workspace ON files (id, workspace_id);
         CREATE INDEX IF NOT EXISTS idx_file_updates_ordered ON file_updates (file_id, seq ASC);
         CREATE INDEX IF NOT EXISTS idx_collab_auth ON workspace_collaborators (workspace_id, user_id);
      `);
   } catch (err: unknown) {
      // Indexes may already exist or table may not be initialized yet in lightweight tests
      logDebug('[DB Pool]', 'ensureDatabaseIndexes skipped:', err instanceof Error ? err.message : String(err));
   }
}

export function getPool(): Pool {
   if (!pool) {
      pool = new Pool({
         connectionString: process.env.DATABASE_URL || 'postgresql://postgres:my_secure_db_password@localhost:5432/sandbox',
         max: 30,
         idleTimeoutMillis: 10000,
         connectionTimeoutMillis: 3000,
         statement_timeout: 5000, // 5s hard ceiling against runaway query stalls
         query_timeout: 5000,
         keepAlive: true,
         keepAliveInitialDelayMillis: 10000,
         application_name: 'NexusIDE-Cluster',
      });

      pool.on('error', (err: Error) => {
         logError('[DB Pool]', 'Unexpected error:', err);
      });

      if (process.env.DEBUG_DB === 'true') {
         pool.on('connect', () => {
            logDebug('[DB Pool]', 'Client connection established');
         });
         pool.on('remove', () => {
            logDebug('[DB Pool]', 'Client connection removed');
         });
      }

      ensureDatabaseIndexes(pool).catch((err: unknown) => {
         logWarn('[DB Pool]', 'Deferred index creation failed:', err instanceof Error ? err.message : String(err));
      });
   }
   return pool;
}