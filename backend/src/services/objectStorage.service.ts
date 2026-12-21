/**
 * Purpose: S3-compatible Object Storage adapter (MinIO locally, AWS S3 / Cloudflare R2 in production).
 * High-Level Architecture: Offloads immutable SHA-256 `git_blobs` payloads out of PostgreSQL BYTEA rows
 * while keeping relational hash keys, tree manifests, and deduplication constraints in PostgreSQL.
 * Primary Trade-offs: Transparently disabled when `S3_ENDPOINT` is unset so local dev/unit tests without
 * MinIO fall back to inline PostgreSQL BYTEA storage seamlessly.
 */

import {
   S3Client,
   HeadBucketCommand,
   CreateBucketCommand,
   HeadObjectCommand,
   PutObjectCommand,
   GetObjectCommand,
   DeleteObjectsCommand,
} from '@aws-sdk/client-s3';
import { logDebug, logWarn } from './logger.service.js';

export interface S3LikeClient {
   send(command: unknown): Promise<unknown>;
}

const BLOB_PREFIX = 'blobs/';

class ObjectStorageService {
   private client: S3LikeClient | null = null;
   private bucketReadyPromise: Promise<void> | null = null;

   public isEnabled(): boolean {
      return Boolean(process.env.S3_ENDPOINT?.trim());
   }

   private getBucket(): string {
      return process.env.S3_BUCKET?.trim() || 'nexus-blobs';
   }

   private getClient(): S3LikeClient {
      if (!this.client) {
         const endpoint = process.env.S3_ENDPOINT?.trim();
         this.client = new S3Client({
            ...(endpoint ? { endpoint } : {}),
            region: process.env.S3_REGION || 'us-east-1',
            forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
            credentials: {
               accessKeyId: process.env.S3_ACCESS_KEY || 'nexus_admin',
               secretAccessKey: process.env.S3_SECRET_KEY || 'nexus_minio_password',
            },
         }) as unknown as S3LikeClient;
      }
      return this.client;
   }

   /** Test helper to inject a mock S3 client or reset cached state. */
   public setClientForTest(mockClient: S3LikeClient | null): void {
      this.client = mockClient;
      this.bucketReadyPromise = null;
   }

   private async ensureBucket(): Promise<void> {
      if (!this.bucketReadyPromise) {
         this.bucketReadyPromise = (async () => {
            const client = this.getClient();
            const bucket = this.getBucket();
            try {
               await client.send(new HeadBucketCommand({ Bucket: bucket }));
            } catch {
               await client.send(new CreateBucketCommand({ Bucket: bucket }));
               logDebug('[ObjectStorage]', `Created S3 bucket: ${bucket}`);
            }
         })().catch((err: unknown) => {
            this.bucketReadyPromise = null;
            throw err;
         });
      }
      return this.bucketReadyPromise;
   }

   public blobKey(hash: string): string {
      return `${BLOB_PREFIX}${hash}`;
   }

   public async putBlob(hash: string, body: Buffer | string): Promise<void> {
      if (!this.isEnabled()) return;
      await this.ensureBucket();
      const client = this.getClient();
      const bucket = this.getBucket();
      const key = this.blobKey(hash);

      // Skip re-upload if immutable content-addressed object already exists
      try {
         await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
         return;
      } catch {
         // Not found -> upload
      }

      const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
      await client.send(new PutObjectCommand({
         Bucket: bucket,
         Key: key,
         Body: payload,
         ContentType: 'application/octet-stream',
      }));
   }

   public async putBlobs(blobs: Array<{ hash: string; content: string }>): Promise<void> {
      if (!this.isEnabled() || blobs.length === 0) return;
      await Promise.all(blobs.map((b) => this.putBlob(b.hash, b.content)));
   }

   public async getBlob(hash: string): Promise<Buffer | null> {
      if (!this.isEnabled()) return null;
      await this.ensureBucket();
      const client = this.getClient();
      const res = (await client.send(new GetObjectCommand({
         Bucket: this.getBucket(),
         Key: this.blobKey(hash),
      }))) as { Body?: { transformToByteArray(): Promise<Uint8Array> } };

      if (!res?.Body) return null;
      return Buffer.from(await res.Body.transformToByteArray());
   }

   public async deleteBlobs(hashes: string[]): Promise<number> {
      if (!this.isEnabled() || hashes.length === 0) return 0;
      await this.ensureBucket();
      const client = this.getClient();
      const bucket = this.getBucket();

      let deleted = 0;
      for (let i = 0; i < hashes.length; i += 1000) {
         const batch = hashes.slice(i, i + 1000);
         try {
            await client.send(new DeleteObjectsCommand({
               Bucket: bucket,
               Delete: {
                  Objects: batch.map((h) => ({ Key: this.blobKey(h) })),
                  Quiet: true,
               },
            }));
            deleted += batch.length;
         } catch (err: unknown) {
            logWarn('[ObjectStorage]', 'Batch delete failed:', err instanceof Error ? err.message : String(err));
         }
      }
      return deleted;
   }
}

export const objectStorage = new ObjectStorageService();
export { ObjectStorageService };
