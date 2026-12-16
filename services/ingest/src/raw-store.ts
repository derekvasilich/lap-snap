import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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

/** Local development: write raw payloads under a directory instead of S3. */
export function fileRawPayloadStore(rootDir: string) {
  return async (key: string, raw: RawPayload): Promise<void> => {
    const path = join(rootDir, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, raw.body, 'utf8');
  };
}
