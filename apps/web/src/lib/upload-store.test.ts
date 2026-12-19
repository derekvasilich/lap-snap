import { NotFound, type S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { GET_URL_TTL_S, PART_URL_TTL_S, s3UploadStore } from './upload-store';
import {
  MAX_UPLOAD_BYTES,
  PART_SIZE,
  completeUploadSchema,
  partCount,
  startUploadSchema,
} from './uploads';

function mockClient(
  respond: (name: string, input: Record<string, unknown>) => unknown = () => ({}),
) {
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const client = {
    send: vi.fn(
      async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        const call = { name: command.constructor.name, input: command.input };
        calls.push(call);
        return respond(call.name, call.input);
      },
    ),
  } as unknown as S3Client;
  return { client, calls };
}

describe('s3UploadStore', () => {
  it('deletes in batches of 1000, the most S3 takes per request', async () => {
    const { client, calls } = mockClient(() => ({}));
    await s3UploadStore(client, 'originals').remove(
      Array.from({ length: 2500 }, (_, i) => `k${i}`),
    );
    expect(calls.map((c) => (c.input.Delete as { Objects: unknown[] }).Objects.length)).toEqual([
      1000, 1000, 500,
    ]);
  });

  it('maps each operation to the S3 command on the bucket', async () => {
    const { client, calls } = mockClient((name) =>
      name === 'CreateMultipartUploadCommand'
        ? { UploadId: 'u1' }
        : name === 'HeadObjectCommand'
          ? { ContentLength: 42 }
          : {},
    );
    const presign = vi.fn(async () => 'https://signed');
    const store = s3UploadStore(client, 'originals', presign);

    expect(await store.createMultipart('k', 'image/jpeg')).toBe('u1');
    expect(await store.presignPart('k', 'u1', 2)).toBe('https://signed');
    expect(await store.presignGet('k')).toBe('https://signed');
    expect(await store.presignGet('k', 'my "photo".jpg')).toBe('https://signed');
    await store.complete('k', 'u1', [{ partNumber: 1, etag: '"e"' }]);
    await store.abort('k', 'u1');
    expect(await store.size('k')).toBe(42);
    await store.remove(['a', 'b']);
    await store.remove([]);

    expect(presign).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        input: { Bucket: 'originals', Key: 'k', UploadId: 'u1', PartNumber: 2 },
      }),
      { expiresIn: PART_URL_TTL_S },
    );
    expect(presign).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        constructor: expect.objectContaining({ name: 'GetObjectCommand' }),
        input: { Bucket: 'originals', Key: 'k' },
      }),
      { expiresIn: GET_URL_TTL_S },
    );
    expect(presign).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        input: {
          Bucket: 'originals',
          Key: 'k',
          ResponseContentDisposition: 'attachment; filename="my__photo_.jpg"',
        },
      }),
      { expiresIn: GET_URL_TTL_S },
    );
    expect(calls.map((c) => c.name)).toEqual([
      'CreateMultipartUploadCommand',
      'CompleteMultipartUploadCommand',
      'AbortMultipartUploadCommand',
      'HeadObjectCommand',
      'DeleteObjectsCommand',
    ]);
    expect(calls[0]!.input).toEqual({ Bucket: 'originals', Key: 'k', ContentType: 'image/jpeg' });
    expect(calls[1]!.input).toMatchObject({
      MultipartUpload: { Parts: [{ PartNumber: 1, ETag: '"e"' }] },
    });
    expect(calls[4]!.input).toMatchObject({
      Delete: { Objects: [{ Key: 'a' }, { Key: 'b' }], Quiet: true },
    });
  });

  it('reports a missing object as null and rethrows other errors', async () => {
    const missing = s3UploadStore(
      mockClient(() => {
        throw new NotFound({ message: 'nope', $metadata: {} });
      }).client,
      'b',
    );
    expect(await missing.size('k')).toBeNull();
    const broken = s3UploadStore(
      mockClient(() => {
        throw new Error('denied');
      }).client,
      'b',
    );
    await expect(broken.size('k')).rejects.toThrow('denied');
    const empty = s3UploadStore(mockClient(() => ({})).client, 'b');
    expect(await empty.size('k')).toBeNull();
  });
});

describe('upload validation', () => {
  const valid = {
    galleryId: '0b7c1c84-31a7-4d4c-9b7e-6c0f9d5f0a11',
    filename: 'IMG_1.JPG',
    size: 1000,
    sha256: 'a'.repeat(64),
    contentType: 'image/jpeg',
  };

  it('accepts JPEGs up to the size limit', () => {
    expect(startUploadSchema.safeParse(valid).success).toBe(true);
    expect(startUploadSchema.safeParse({ ...valid, size: MAX_UPLOAD_BYTES }).success).toBe(true);
  });

  it('rejects other types, oversized files and bad hashes with readable messages', () => {
    const issue = (input: object) => startUploadSchema.safeParse(input).error?.issues[0]?.message;
    expect(issue({ ...valid, contentType: 'image/png' })).toBe('Only JPEG photos can be uploaded');
    expect(issue({ ...valid, size: MAX_UPLOAD_BYTES + 1 })).toBe(
      'Photos must be 150 MB or smaller',
    );
    expect(issue({ ...valid, sha256: 'xyz' })).toBe('Expected a hex SHA-256');
    expect(
      completeUploadSchema.safeParse({ ...valid, key: 'k', uploadId: 'u', parts: [] }).success,
    ).toBe(false);
  });

  it('splits files into 8 MB parts', () => {
    expect(partCount(1)).toBe(1);
    expect(partCount(PART_SIZE)).toBe(1);
    expect(partCount(PART_SIZE + 1)).toBe(2);
    expect(partCount(MAX_UPLOAD_BYTES)).toBe(19);
  });
});
