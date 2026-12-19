import Docker from 'dockerode';
import pg from 'pg';
import { createRedisClient, getDatabaseUrl } from './environment.mjs';

const SAFE_PG_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export class CleanupManager {
  /**
   * Remove any Redis keys matching a prefix pattern
   */
  static async cleanupRedis(pattern = 'bench:*') {
    let redis = null;
    try {
      redis = createRedisClient();
      const stream = redis.scanStream({ match: pattern, count: 100 });
      let deletedCount = 0;
      for await (const keys of stream) {
        if (keys.length > 0) {
          await redis.del(...keys);
          deletedCount += keys.length;
        }
      }
      return deletedCount;
    } catch {
      return 0;
    } finally {
      if (redis) {
        await redis.quit().catch(() => {});
      }
    }
  }

  /**
   * Force remove benchmark containers scoped strictly to a run ID or explicit container IDs.
   * NEVER deletes unrelated containers matching broad name patterns.
   */
  static async cleanupContainers(runId, containerIds = []) {
    const sockets = [`${process.env.HOME}/.docker/run/docker.sock`, '/var/run/docker.sock'];
    let docker = null;
    for (const sock of sockets) {
      try {
        const d = new Docker({ socketPath: sock });
        await d.ping();
        docker = d;
        break;
      } catch {}
    }
    if (!docker) return 0;

    let removed = 0;
    // Remove specifically passed container IDs
    for (const id of containerIds) {
      try {
        const c = docker.getContainer(id);
        await c.remove({ force: true, v: true });
        removed++;
      } catch {}
    }

    // If a runId is provided, remove only containers bearing that specific label
    if (runId) {
      try {
        const labeled = await docker.listContainers({
          all: true,
          filters: { label: [`nexus.benchmark.run=${runId}`] }
        });
        for (const item of labeled) {
          try {
            const c = docker.getContainer(item.Id);
            await c.remove({ force: true, v: true });
            removed++;
          } catch {}
        }
      } catch {}
    }

    return removed;
  }

  /**
   * Cleanup Postgres benchmark table (identifier-validated to prevent SQL injection)
   */
  static async cleanupPostgres(tableName = 'bench_file_updates') {
    if (!SAFE_PG_IDENT.test(tableName)) {
      throw new Error(`Invalid PostgreSQL table identifier: ${tableName}`);
    }
    let pool = null;
    try {
      pool = new pg.Pool({ connectionString: getDatabaseUrl() });
      await pool.query(`DROP TABLE IF EXISTS "${tableName}"`);
    } catch {
      // Best-effort cleanup
    } finally {
      if (pool) {
        await pool.end().catch(() => {});
      }
    }
  }
}
