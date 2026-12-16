/**
 * Photo storage: originals (private, full resolution) and derivatives (previews/thumbnails
 * served by the CDN). S3 in AWS; RustFS (S3-compatible, in docker compose) locally.
 */
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';

export interface PhotoStorage {
  getOriginal(key: string): Promise<Uint8Array>;
  putDerivative(key: string, body: Uint8Array, contentType: string): Promise<void>;
}

export interface StorageConfig {
  originalsBucket: string;
  derivativesBucket: string;
  /** Custom endpoint for local S3 (RustFS) in development. */
  endpoint?: string;
}

export function storageConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): StorageConfig {
  const { ORIGINALS_BUCKET, DERIVATIVES_BUCKET, S3_ENDPOINT } = env;
  if (!ORIGINALS_BUCKET || !DERIVATIVES_BUCKET) {
    throw new Error('ORIGINALS_BUCKET and DERIVATIVES_BUCKET must be set');
  }
  return {
    originalsBucket: ORIGINALS_BUCKET,
    derivativesBucket: DERIVATIVES_BUCKET,
    endpoint: S3_ENDPOINT || undefined,
  };
}

/** S3 client; with an endpoint (local S3) it uses path-style URLs and static dev credentials. */
export function createS3Client(config: Pick<StorageConfig, 'endpoint'>): S3Client {
  // Checksums only when S3 requires them: otherwise presigned upload URLs carry a checksum of
  // an empty body, and every browser upload fails with BadDigest.
  const base: S3ClientConfig = { requestChecksumCalculation: 'WHEN_REQUIRED' };
  const options: S3ClientConfig = config.endpoint
    ? {
        ...base,
        endpoint: config.endpoint,
        forcePathStyle: true,
        region: process.env.AWS_REGION ?? 'us-east-1',
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'lapsnap',
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'lapsnap-dev-secret',
        },
      }
    : base;
  return new S3Client(options);
}

export function s3PhotoStorage(
  client: Pick<S3Client, 'send'>,
  config: Pick<StorageConfig, 'originalsBucket' | 'derivativesBucket'>,
): PhotoStorage {
  return {
    async getOriginal(key) {
      const res = await client.send(
        new GetObjectCommand({ Bucket: config.originalsBucket, Key: key }),
      );
      return res.Body!.transformToByteArray();
    },
    async putDerivative(key, body, contentType) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.derivativesBucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );
    },
  };
}
