import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { RawPayload } from '@lapsnap/core';

/** Archive raw source payloads in S3 so results can be re-parsed when parsers improve. */
export function s3RawPayloadStore(client: Pick<S3Client, 'send'>, bucket: string) {
  return async (key: string, raw: RawPayload): Promise<void> => {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: raw.body,
        ContentType: `${raw.contentType}; charset=utf-8`,
        Metadata: { platform: raw.platform, 'source-url': encodeURI(raw.sourceUrl) },
      }),
    );
  };
}
