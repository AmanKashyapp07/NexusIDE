/**
 * Vitest Global Setup — runs once before the test worker pool starts.
 */
import { EventEmitter } from 'events';
import path from 'path';
import dotenv from 'dotenv';
import pg from 'pg';
import Redis from 'ioredis';

export async function setup() {
  EventEmitter.defaultMaxListeners = 100;
  process.setMaxListeners(100);

  dotenv.config({ path: path.resolve(__dirname, '../backend/.env'), quiet: true });
  process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
  process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'silent';

  if (process.env.REQUIRE_INFRA === 'true') {
    const dbUrl = process.env.DATABASE_URL || 'postgresql://postgres@localhost:5432/sandbox';
    const pool = new pg.Pool({ connectionString: dbUrl, connectionTimeoutMillis: 3000 });
    try {
      await pool.query('SELECT 1');
    } finally {
      await pool.end().catch(() => {});
    }

    const redisHost = process.env.REDIS_HOST || '127.0.0.1';
    const redisPort = parseInt(process.env.REDIS_PORT || '6379', 10);
    const redis = process.env.REDIS_URL
      ? new Redis(process.env.REDIS_URL, { connectTimeout: 3000, maxRetriesPerRequest: 1 })
      : new Redis({ host: redisHost, port: redisPort, connectTimeout: 3000, maxRetriesPerRequest: 1 });
    try {
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error(`Unexpected Redis PING response: ${pong}`);
    } finally {
      await redis.quit().catch(() => {});
    }
  }
}

export function teardown() {}
