import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ObjectStorageService, type S3LikeClient } from '../../backend/src/services/objectStorage.service';

interface CommandShape {
  constructor: { name: string };
  input?: {
    Key?: string;
    Body?: Buffer | string;
    Delete?: { Objects?: Array<{ Key?: string }> };
  };
}

describe('ObjectStorageService (S3 / MinIO CAS Blob Adapter)', () => {
  const originalEndpoint = process.env.S3_ENDPOINT;
  const originalBucket = process.env.S3_BUCKET;

  afterEach(() => {
    if (originalEndpoint === undefined) delete process.env.S3_ENDPOINT;
    else process.env.S3_ENDPOINT = originalEndpoint;
    if (originalBucket === undefined) delete process.env.S3_BUCKET;
    else process.env.S3_BUCKET = originalBucket;
  });

  it('is disabled when S3_ENDPOINT is unset and safely no-ops', async () => {
    delete process.env.S3_ENDPOINT;
    const svc = new ObjectStorageService();
    expect(svc.isEnabled()).toBe(false);
    await expect(svc.putBlob('abc', 'hello')).resolves.toBeUndefined();
    await expect(svc.getBlob('abc')).resolves.toBeNull();
    await expect(svc.deleteBlobs(['abc'])).resolves.toBe(0);
  });

  describe('when S3_ENDPOINT is configured', () => {
    let store: Map<string, Buffer>;
    let bucketExists: boolean;
    let svc: ObjectStorageService;

    beforeEach(() => {
      process.env.S3_ENDPOINT = 'http://127.0.0.1:9000';
      process.env.S3_BUCKET = 'nexus-test-bucket';
      store = new Map();
      bucketExists = false;
      svc = new ObjectStorageService();

      const mockClient: S3LikeClient = {
        async send(rawCmd: unknown) {
          const cmd = rawCmd as CommandShape;
          const name = cmd.constructor.name;
          if (name === 'HeadBucketCommand') {
            if (!bucketExists) throw new Error('NoSuchBucket');
            return {};
          }
          if (name === 'CreateBucketCommand') {
            bucketExists = true;
            return {};
          }
          if (name === 'HeadObjectCommand') {
            const key = cmd.input?.Key ?? '';
            if (!store.has(key)) throw new Error('NotFound');
            return {};
          }
          if (name === 'PutObjectCommand') {
            const key = cmd.input?.Key ?? '';
            const body = cmd.input?.Body;
            store.set(key, Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
            return {};
          }
          if (name === 'GetObjectCommand') {
            const key = cmd.input?.Key ?? '';
            const buf = store.get(key);
            if (!buf) return {};
            return {
              Body: {
                async transformToByteArray() {
                  return new Uint8Array(buf);
                },
              },
            };
          }
          if (name === 'DeleteObjectsCommand') {
            for (const obj of cmd.input?.Delete?.Objects ?? []) {
              if (obj.Key) store.delete(obj.Key);
            }
            return {};
          }
          return {};
        },
      };

      svc.setClientForTest(mockClient);
    });

    it('creates missing bucket, uploads deduplicated blobs, retrieves, and batch-deletes', async () => {
      expect(svc.isEnabled()).toBe(true);

      const hash = 'a'.repeat(64);
      await svc.putBlob(hash, 'console.log("nexus");');
      expect(bucketExists).toBe(true);
      expect(store.get(`blobs/${hash}`)?.toString('utf8')).toBe('console.log("nexus");');

      // Re-uploading same immutable hash skips PutObject via HeadObject hit
      store.set(`blobs/${hash}`, Buffer.from('sentinel-existing'));
      await svc.putBlob(hash, 'new-content-ignored-for-existing-hash');
      expect(store.get(`blobs/${hash}`)?.toString('utf8')).toBe('sentinel-existing');

      const fetched = await svc.getBlob(hash);
      expect(fetched?.toString('utf8')).toBe('sentinel-existing');

      const deleted = await svc.deleteBlobs([hash]);
      expect(deleted).toBe(1);
      expect(store.has(`blobs/${hash}`)).toBe(false);
    });
  });
});
