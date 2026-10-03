import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Object storage abstraction.
 *
 * Bucket strategy (three buckets, least privilege):
 *
 *   uploads  private   Quarantine. Browsers PUT raw files here with a signed
 *                      URL. Nothing in it is ever served to anyone.
 *   media    public    Processed, re-encoded renditions only, under immutable
 *                      keys. Fronted by the CDN (CDN_URL).
 *   private  private   Message attachments and data exports. Readable only
 *                      through short-lived signed GET URLs.
 *
 * Raw uploads never become public: the worker validates, scans and re-encodes
 * each file before writing a rendition to `media` or `private`.
 */

export type BucketRole = 'uploads' | 'media' | 'private';

export interface StorageConfig {
  endpoint?: string;
  region: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
  buckets: Record<BucketRole, string>;
  /** Public base URL of the media bucket (CDN origin), without trailing slash. */
  cdnUrl: string;
}

export interface ObjectHead {
  sizeBytes: number;
  contentType: string | null;
  etag: string | null;
}

export interface PresignedPut {
  url: string;
  method: 'PUT';
  /** Headers the client must send exactly; they are part of the signature. */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface PutOptions {
  contentType: string;
  /** Long-lived immutable caching for content-addressed / versioned keys. */
  immutable?: boolean;
  contentDisposition?: string;
}

export interface ObjectStorage {
  bucketName(role: BucketRole): string;
  presignPut(role: BucketRole, key: string, opts: { contentType: string; contentLength: number; expiresInSec?: number }): Promise<PresignedPut>;
  presignGet(role: BucketRole, key: string, opts?: { expiresInSec?: number; downloadName?: string }): Promise<string>;
  head(role: BucketRole, key: string): Promise<ObjectHead | null>;
  getStream(role: BucketRole, key: string): Promise<Readable>;
  put(role: BucketRole, key: string, body: Buffer | Readable, opts: PutOptions & { contentLength?: number }): Promise<void>;
  delete(role: BucketRole, key: string): Promise<void>;
  deletePrefix(role: BucketRole, prefix: string): Promise<number>;
  /** Public CDN URL for a key in the media bucket. */
  publicUrl(key: string): string;
  /** Liveness probe for readiness checks. */
  ping(): Promise<void>;
}

function isNotFound(err: unknown): boolean {
  return (
    err instanceof S3ServiceException &&
    (err.$metadata.httpStatusCode === 404 || err.name === 'NotFound' || err.name === 'NoSuchKey')
  );
}

export class S3ObjectStorage implements ObjectStorage {
  readonly client: S3Client;

  constructor(private readonly config: StorageConfig) {
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
      // Checksums are opt-in so presigned PUTs work from a plain browser fetch()
      // and against S3-compatible stores that do not implement CRC trailers.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  bucketName(role: BucketRole): string {
    return this.config.buckets[role];
  }

  async presignPut(
    role: BucketRole,
    key: string,
    opts: { contentType: string; contentLength: number; expiresInSec?: number },
  ): Promise<PresignedPut> {
    const expiresIn = opts.expiresInSec ?? 15 * 60;
    // Content-Type and Content-Length are signed: the client cannot upload a
    // different type, or more bytes, than it declared and we approved.
    const command = new PutObjectCommand({
      Bucket: this.bucketName(role),
      Key: key,
      ContentType: opts.contentType,
      ContentLength: opts.contentLength,
    });
    const url = await getSignedUrl(this.client, command, {
      expiresIn,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
    return {
      url,
      method: 'PUT',
      headers: { 'Content-Type': opts.contentType },
      expiresAt: new Date(Date.now() + expiresIn * 1000),
    };
  }

  async presignGet(role: BucketRole, key: string, opts: { expiresInSec?: number; downloadName?: string } = {}): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucketName(role),
      Key: key,
      ResponseContentDisposition: opts.downloadName
        ? `attachment; filename="${opts.downloadName.replace(/[^\w.\- ]/g, '_')}"`
        : undefined,
    });
    return getSignedUrl(this.client, command, { expiresIn: opts.expiresInSec ?? 10 * 60 });
  }

  async head(role: BucketRole, key: string): Promise<ObjectHead | null> {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucketName(role), Key: key }));
      return { sizeBytes: Number(res.ContentLength ?? 0), contentType: res.ContentType ?? null, etag: res.ETag ?? null };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async getStream(role: BucketRole, key: string): Promise<Readable> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucketName(role), Key: key }));
    if (!res.Body) throw new Error(`object ${key} has no body`);
    return res.Body as Readable;
  }

  async put(
    role: BucketRole,
    key: string,
    body: Buffer | Readable,
    opts: PutOptions & { contentLength?: number },
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucketName(role),
        Key: key,
        Body: body,
        ContentType: opts.contentType,
        ContentLength: Buffer.isBuffer(body) ? body.length : opts.contentLength,
        ContentDisposition: opts.contentDisposition,
        CacheControl: opts.immutable ? 'public, max-age=31536000, immutable' : undefined,
      }),
    );
  }

  async delete(role: BucketRole, key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucketName(role), Key: key }));
  }

  async deletePrefix(role: BucketRole, prefix: string): Promise<number> {
    if (!prefix || prefix.length < 8) throw new Error('refusing to delete a dangerously short prefix');
    const Bucket = this.bucketName(role);
    let deleted = 0;
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }));
      const keys = (page.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (keys.length) {
        await this.client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys, Quiet: true } }));
        deleted += keys.length;
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return deleted;
  }

  publicUrl(key: string): string {
    return `${this.config.cdnUrl.replace(/\/+$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }

  async ping(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucketName('media') }));
  }

  /**
   * Create the three buckets and apply their policies. Used for local
   * development (MinIO) and by infrastructure bootstrap; in production the
   * buckets should be provisioned by infrastructure-as-code instead.
   */
  async ensureBuckets(corsOrigins: string[]): Promise<void> {
    for (const role of ['uploads', 'media', 'private'] as const) {
      const Bucket = this.bucketName(role);
      try {
        await this.client.send(new HeadBucketCommand({ Bucket }));
      } catch {
        await this.client.send(new CreateBucketCommand({ Bucket }));
      }
    }

    // Only the media bucket is world-readable, and only for GetObject.
    await this.client.send(
      new PutBucketPolicyCommand({
        Bucket: this.bucketName('media'),
        Policy: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Sid: 'PublicReadProcessedMedia',
              Effect: 'Allow',
              Principal: { AWS: ['*'] },
              Action: ['s3:GetObject'],
              Resource: [`arn:aws:s3:::${this.bucketName('media')}/*`],
            },
          ],
        }),
      }),
    );

    // Browsers PUT directly to the uploads bucket, so it needs CORS. MinIO
    // applies a permissive global CORS policy and rejects this call; that is
    // fine for local development.
    try {
      await this.client.send(
        new PutBucketCorsCommand({
          Bucket: this.bucketName('uploads'),
          CORSConfiguration: {
            CORSRules: [
              {
                AllowedOrigins: corsOrigins,
                AllowedMethods: ['PUT'],
                AllowedHeaders: ['content-type', 'content-length'],
                ExposeHeaders: ['ETag'],
                MaxAgeSeconds: 3600,
              },
            ],
          },
        }),
      );
    } catch (err) {
      if (!(err instanceof S3ServiceException) || err.$metadata.httpStatusCode !== 501) {
        if (!(err instanceof S3ServiceException && err.name === 'NotImplemented')) throw err;
      }
    }
  }
}
