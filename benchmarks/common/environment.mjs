import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import os from 'os';
import Docker from 'dockerode';
import Redis from 'ioredis';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../backend/.env'), quiet: true });

export function getRedisOptions(overrides = {}) {
  const host = process.env.REDIS_HOST || '127.0.0.1';
  const port = parseInt(process.env.REDIS_PORT || '6379', 10);
  const password = process.env.REDIS_PASSWORD || undefined;
  return {
    ...(process.env.REDIS_URL ? {} : { host, port, password }),
    connectTimeout: 1500,
    maxRetriesPerRequest: 1,
    ...overrides
  };
}

export function createRedisClient(overrides = {}) {
  const opts = getRedisOptions(overrides);
  return process.env.REDIS_URL ? new Redis(process.env.REDIS_URL, opts) : new Redis(opts);
}

export function getDatabaseUrl() {
  return process.env.DATABASE_URL || 'postgresql://postgres@localhost:5432/sandbox';
}

export async function detectEnvironment() {
  const redisHost = process.env.REDIS_HOST || '127.0.0.1';
  const redisPort = parseInt(process.env.REDIS_PORT || '6379', 10);
  const dbUrl = getDatabaseUrl();
  const dbName = dbUrl.split('/').pop()?.split('?')[0] || 'sandbox';

  const env = {
    timestamp: new Date().toISOString(),
    os: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model || 'Unknown',
      totalMemoryGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
      freeMemoryGb: Number((os.freemem() / (1024 ** 3)).toFixed(2))
    },
    runtime: {
      node: process.version,
      v8: process.versions.v8,
      uv: process.versions.uv
    },
    services: {
      docker: { available: false, version: null, socket: null },
      redis: { available: false, version: null, host: redisHost, port: redisPort },
      postgres: { available: false, version: null, database: dbName }
    }
  };

  // Test Docker
  const possibleSockets = [
    `${process.env.HOME}/.docker/run/docker.sock`,
    '/var/run/docker.sock'
  ];
  for (const sock of possibleSockets) {
    try {
      const docker = new Docker({ socketPath: sock });
      const ping = await docker.ping();
      if (ping) {
        const info = await docker.info();
        env.services.docker = {
          available: true,
          version: info.ServerVersion,
          socket: sock,
          containers: info.Containers,
          images: info.Images
        };
        break;
      }
    } catch {}
  }

  // Test Redis
  let redis = null;
  try {
    redis = createRedisClient();
    const pong = await redis.ping();
    if (pong === 'PONG') {
      const serverInfo = await redis.info('server');
      const versionMatch = serverInfo.match(/redis_version:([^\r\n]+)/);
      env.services.redis = {
        available: true,
        version: versionMatch ? versionMatch[1] : 'unknown',
        host: redisHost,
        port: redisPort
      };
    }
  } catch (err) {
    env.services.redis.error = err.message;
  } finally {
    if (redis) {
      await redis.quit().catch(() => {});
    }
  }

  // Test PostgreSQL
  let pool = null;
  try {
    pool = new pg.Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });
    const res = await pool.query('SELECT version()');
    if (res.rows && res.rows[0]) {
      env.services.postgres = {
        available: true,
        version: res.rows[0].version,
        database: dbName
      };
    }
  } catch (err) {
    env.services.postgres.error = err.message;
  } finally {
    if (pool) {
      await pool.end().catch(() => {});
    }
  }

  return env;
}
