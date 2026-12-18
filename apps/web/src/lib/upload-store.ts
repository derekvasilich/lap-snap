/** S3 implementation of `UploadStore` (AWS S3 in the cloud, RustFS locally). */
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NotFound,
  UploadPartCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { UploadStore } from './uploads';

/** Presigned part URLs stay valid long enough for a slow connection to finish a big file. */
export const PART_URL_TTL_S = 60 * 60;
/** Viewing an original: long enough to load it, short enough that a copied link soon dies. */
export const GET_URL_TTL_S = 5 * 60;

export function s3UploadStore(
  client: S3Client,
  bucket: string,
  presign: typeof getSignedUrl = getSignedUrl,
): UploadStore {
  return {
    async createMultipart(key, contentType) {
      const res = await client.send(
        new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
      );
      return res.UploadId!;
    },
    presignPart(key, uploadId, partNumber) {
      return presign(
        client,
        new UploadPartCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
        }),
        { expiresIn: PART_URL_TTL_S },
      );
    },
    async complete(key, uploadId, parts) {
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
          },
        }),
      );
    },
    async abort(key, uploadId) {
      await client.send(
        new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }),
      );
    },
    async size(key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return res.ContentLength ?? null;
      } catch (err) {
        if (err instanceof NotFound) return null;
        throw err;
      }
    },
    presignGet(key, downloadName, expiresIn = GET_URL_TTL_S) {
      const disposition = downloadName
        ? `attachment; filename="${downloadName.replace(/[^\w.-]/g, '_')}"`
        : undefined;
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentDisposition: disposition,
      });
      return presign(client, command, { expiresIn });
    },
    async remove(keys) {
      // S3 deletes at most 1000 objects per request (a whole gallery can be more).
      for (let i = 0; i < keys.length; i += 1000) {
        await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
          }),
        );
      }
    },
  };
}
