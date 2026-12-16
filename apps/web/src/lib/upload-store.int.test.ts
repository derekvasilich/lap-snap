/**
 * The real browser path against S3-compatible storage (RustFS): presigned part PUTs with no
 * SDK in the loop, then complete. Guards the checksum setting in createS3Client — without it
 * every presigned part PUT fails with BadDigest.
 */
import { CreateBucketCommand, type S3Client } from '@aws-sdk/client-s3';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createS3Client } from '@lapsnap/media';
import { s3UploadStore } from './upload-store';

const BUCKET = 'originals-test';
let container: StartedTestContainer;
let client: S3Client;

beforeAll(async () => {
  container = await new GenericContainer('rustfs/rustfs:latest')
    .withEnvironment({ RUSTFS_ACCESS_KEY: 'lapsnap', RUSTFS_SECRET_KEY: 'lapsnap-dev-secret' })
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
  process.env.AWS_ACCESS_KEY_ID = 'lapsnap';
  process.env.AWS_SECRET_ACCESS_KEY = 'lapsnap-dev-secret';
  client = createS3Client({
    endpoint: `http://${container.getHost()}:${container.getMappedPort(9000)}`,
  });
  for (let attempt = 1; ; attempt++) {
    try {
      await client.send(new CreateBucketCommand({ Bucket: BUCKET }));
      break;
    } catch (err) {
      if (attempt >= 20) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
});

afterAll(async () => {
  client?.destroy();
  await container?.stop();
});

describe('s3UploadStore against S3-compatible storage', () => {
  it('accepts presigned part PUTs from a plain HTTP client and assembles the object', async () => {
    const store = s3UploadStore(client, BUCKET);
    const key = 'originals/test/photo.jpg';
    const partSize = 5 * 1024 * 1024; // S3 minimum for every part but the last
    const body = new Uint8Array(partSize + 1234).map((_, i) => i % 251);

    const uploadId = await store.createMultipart(key, 'image/jpeg');
    const chunks = [body.subarray(0, partSize), body.subarray(partSize)];
    const parts = [];
    for (const [i, chunk] of chunks.entries()) {
      const url = await store.presignPart(key, uploadId, i + 1);
      const res = await fetch(url, { method: 'PUT', body: chunk });
      expect(res.status, await res.clone().text()).toBe(200);
      parts.push({ partNumber: i + 1, etag: res.headers.get('etag')! });
    }
    await store.complete(key, uploadId, parts);
    expect(await store.size(key)).toBe(body.length);

    await store.remove([key]);
    expect(await store.size(key)).toBeNull();
  });

  it('aborts an unfinished upload', async () => {
    const store = s3UploadStore(client, BUCKET);
    const key = 'originals/test/aborted.jpg';
    const uploadId = await store.createMultipart(key, 'image/jpeg');
    await store.abort(key, uploadId);
    await expect(store.complete(key, uploadId, [{ partNumber: 1, etag: '"x"' }])).rejects.toThrow();
  });
});
