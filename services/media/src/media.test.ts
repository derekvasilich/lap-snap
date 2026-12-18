import type { SQSEvent } from 'aws-lambda';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { makeDerivatives, PREVIEW_LONG_EDGE, THUMB_LONG_EDGE, watermarkSvg } from './derivatives';
import { estimateCaptureMs, exifDateTime, readPhotoMetadata, text } from './exif';
import {
  createProcessHandler,
  depsFromEnv,
  handler,
  processThenTag,
} from './handlers/process-photo';
import { sqsPhotoQueue } from './photo-queue';
import { createS3Client, s3PhotoStorage, storageConfigFromEnv } from './storage';
import { sqsTaggingQueue, taggingQueueUrlsFromEnv } from './tagging-queue';
import { testJpeg } from './test-images';

const nikon = {
  IFD0: { Make: 'NIKON CORPORATION', Model: 'NIKON Z 6_2' },
  IFD2: {
    DateTimeOriginal: '2025:10:05 10:12:33',
    SubSecTimeOriginal: '45',
    OffsetTimeOriginal: '-04:00',
  },
};

describe('exif', () => {
  it('reads capture time, offset and camera as the camera wrote them', async () => {
    const meta = await readPhotoMetadata(await testJpeg({ exif: nikon }));
    expect(meta).toEqual({
      capturedAtRaw: '2025-10-05T10:12:33.450',
      capturedAtOffset: '-04:00',
      cameraModel: 'NIKON Z 6_2',
      cameraSerial: null,
    });
  });

  it('prefixes the make when the model omits it', async () => {
    const meta = await readPhotoMetadata(
      await testJpeg({ exif: { IFD0: { Make: 'Canon', Model: 'EOS R5' } } }),
    );
    expect(meta.cameraModel).toBe('Canon EOS R5');
  });

  it('copes with photos that have no metadata, or are not images', async () => {
    const empty = {
      capturedAtRaw: null,
      capturedAtOffset: null,
      cameraModel: null,
      cameraSerial: null,
    };
    expect(await readPhotoMetadata(await testJpeg())).toEqual(empty);
    expect(await readPhotoMetadata(new TextEncoder().encode('not a jpeg'))).toEqual(empty);
  });

  it('normalises tag values (numeric serials, padded strings)', () => {
    expect(text(6012345)).toBe('6012345');
    expect(text(' Z 6_2\0\0')).toBe('Z 6_2');
    expect(text('  ')).toBeNull();
    expect(text(undefined)).toBeNull();
  });

  it.each([
    ['2025:10:05 10:12:33', null, '2025-10-05T10:12:33.000'],
    ['2025:10:05 10:12:33', '7', '2025-10-05T10:12:33.700'],
    ['2025:10:05 10:12:33', '1234', '2025-10-05T10:12:33.123'],
    ['0000:00:00 00:00:00', null, null],
    ['garbage', null, null],
    [null, null, null],
  ])('exifDateTime(%s, %s) → %s', (dt, sub, expected) => {
    expect(exifDateTime(dt, sub)).toBe(expected);
  });

  it('estimates the capture instant from the offset, else the event time zone', () => {
    const raw = '2025-10-05T10:12:33.450';
    expect(estimateCaptureMs({ capturedAtRaw: raw, capturedAtOffset: '-04:00' }, 'UTC')).toBe(
      Date.UTC(2025, 9, 5, 14, 12, 33, 450),
    );
    expect(estimateCaptureMs({ capturedAtRaw: raw, capturedAtOffset: '+05:30' }, 'UTC')).toBe(
      Date.UTC(2025, 9, 5, 4, 42, 33, 450),
    );
    expect(
      estimateCaptureMs({ capturedAtRaw: raw, capturedAtOffset: null }, 'America/Toronto'),
    ).toBe(Date.UTC(2025, 9, 5, 14, 12, 33, 450));
    expect(estimateCaptureMs({ capturedAtRaw: null, capturedAtOffset: null }, 'UTC')).toBeNull();
  });
});

describe('derivatives', () => {
  it('makes a watermarked preview and thumbnail without metadata', async () => {
    const derived = await makeDerivatives(await testJpeg({ exif: nikon }), 'Sam Shutter · LapSnap');
    expect({ width: derived.width, height: derived.height }).toEqual({ width: 3000, height: 2000 });
    const preview = await sharp(derived.preview).metadata();
    const thumb = await sharp(derived.thumb).metadata();
    expect([preview.width, preview.height]).toEqual([PREVIEW_LONG_EDGE, 1067]);
    expect([thumb.width, thumb.height]).toEqual([THUMB_LONG_EDGE, 320]);
    expect(preview.exif).toBeUndefined();
    expect(await readPhotoMetadata(derived.preview)).toMatchObject({ capturedAtRaw: null });
  });

  it('never enlarges small images and handles portrait orientation', async () => {
    const derived = await makeDerivatives(await testJpeg({ width: 300, height: 450 }), 'X');
    const preview = await sharp(derived.preview).metadata();
    expect([preview.width, preview.height]).toEqual([300, 450]);
  });

  it('rejects files that are not images', async () => {
    await expect(makeDerivatives(new TextEncoder().encode('nope'), 'X')).rejects.toThrow();
  });

  it('escapes the watermark text', () => {
    expect(watermarkSvg(100, 100, '<b>&"').toString()).toContain('&#60;b&#62;&#38;&#34;');
  });
});

describe('storage', () => {
  it('reads config from the environment', () => {
    expect(() => storageConfigFromEnv({})).toThrow(/ORIGINALS_BUCKET/);
    expect(
      storageConfigFromEnv({ ORIGINALS_BUCKET: 'o', DERIVATIVES_BUCKET: 'd', S3_ENDPOINT: '' }),
    ).toEqual({ originalsBucket: 'o', derivativesBucket: 'd', endpoint: undefined });
  });

  it('uses path-style URLs for a custom (local S3) endpoint', async () => {
    const local = createS3Client({ endpoint: 'http://localhost:9000' });
    expect(local.config.forcePathStyle).toBe(true);
    expect(createS3Client({}).config.forcePathStyle).toBe(false);
    expect(await local.config.requestChecksumCalculation()).toBe('WHEN_REQUIRED');
  });

  it('gets originals and puts cacheable derivatives', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ Body: { transformToByteArray: async () => new Uint8Array([1, 2]) } })
      .mockResolvedValueOnce({});
    const storage = s3PhotoStorage({ send } as never, {
      originalsBucket: 'o',
      derivativesBucket: 'd',
    });
    expect(await storage.getOriginal('originals/a.jpg')).toEqual(new Uint8Array([1, 2]));
    await storage.putDerivative('previews/a.jpg', new Uint8Array([3]), 'image/jpeg');
    expect(send.mock.calls[0]![0].input).toEqual({ Bucket: 'o', Key: 'originals/a.jpg' });
    expect(send.mock.calls[1]![0].input).toMatchObject({
      Bucket: 'd',
      Key: 'previews/a.jpg',
      ContentType: 'image/jpeg',
      CacheControl: 'public, max-age=31536000, immutable',
    });
  });
});

describe('photo queue and handler', () => {
  it('sends photo ids to SQS in batches of 10', async () => {
    const send = vi.fn().mockResolvedValue({ Failed: [] });
    const ids = Array.from({ length: 23 }, (_, i) => `p${i}`);
    await sqsPhotoQueue({ send } as never, 'https://sqs/q').enqueue(ids);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2]![0].input.Entries).toEqual([
      { Id: '0', MessageBody: '{"photoId":"p20"}' },
      { Id: '1', MessageBody: '{"photoId":"p21"}' },
      { Id: '2', MessageBody: '{"photoId":"p22"}' },
    ]);
    send.mockResolvedValueOnce({ Failed: [{ Id: '0' }] });
    await expect(sqsPhotoQueue({ send } as never, 'q').enqueue(['x'])).rejects.toThrow(/Failed/);
  });

  it('reports only failed messages', async () => {
    const process = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom'));
    const log = { error: vi.fn() };
    const event = {
      Records: [
        { messageId: 'a', body: '{"photoId":"p1"}' },
        { messageId: 'b', body: '{"photoId":"p2"}' },
        { messageId: 'c', body: '{}' },
        { messageId: 'd', body: 'not json' },
      ],
    } as SQSEvent;
    await expect(createProcessHandler(process, log)(event)).resolves.toEqual({
      batchItemFailures: [
        { itemIdentifier: 'b' },
        { itemIdentifier: 'c' },
        { itemIdentifier: 'd' },
      ],
    });
    expect(process).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledTimes(3);
  });

  it('wires production dependencies lazily and reports failures', async () => {
    vi.stubEnv('ORIGINALS_BUCKET', '');
    const result = await handler({
      Records: [{ messageId: 'm', body: '{"photoId":"p"}' }],
    } as SQSEvent);
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm' }]);
    vi.unstubAllEnvs();
  });

  it('processes through the production wiring once configured', async () => {
    vi.stubEnv('ORIGINALS_BUCKET', 'o');
    vi.stubEnv('DERIVATIVES_BUCKET', 'd');
    vi.stubEnv('DATABASE_URL', 'postgres://u:p@127.0.0.1:1/none'); // refuses connections
    const result = await handler({
      Records: [{ messageId: 'm', body: '{"photoId":"0b7c1c84-31a7-4d4c-9b7e-6c0f9d5f0a11"}' }],
    } as SQSEvent);
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm' }]);
    vi.unstubAllEnvs();
  });

  it('builds production dependencies from the environment', () => {
    const deps = depsFromEnv({
      ORIGINALS_BUCKET: 'o',
      DERIVATIVES_BUCKET: 'd',
      DATABASE_URL: 'postgres://u:p@localhost:5432/none',
      DEFAULT_TIME_ZONE: 'America/Vancouver',
    });
    expect(deps.timeZone).toBe('America/Vancouver');
    expect(deps.storage.getOriginal).toBeTypeOf('function');
  });

  it('hands processed photos to plate reading, but not skipped ones', async () => {
    const photoProcessed = vi.fn().mockResolvedValue(undefined);
    const run = processThenTag(
      async (id) =>
        id === 'gone'
          ? { status: 'skipped', photoId: id, reason: 'photo deleted' }
          : { status: 'processed', photoId: id, capturedAtMs: 1 },
      { photoProcessed },
    );
    await run('p1');
    await run('gone');
    expect(photoProcessed.mock.calls).toEqual([['p1']]);
  });
});

describe('tagging queue', () => {
  it('sends photos to plate reading and gallery solves to the FIFO queue', async () => {
    const send = vi.fn().mockResolvedValue({});
    const queue = sqsTaggingQueue(
      { send } as never,
      taggingQueueUrlsFromEnv({
        TAGGING_QUEUE_URL: 'https://sqs/tagging',
        SOLVE_QUEUE_URL: 'https://sqs/solve.fifo',
      }),
    );
    await queue.photoProcessed('p1');
    await queue.requestSolve('g1');
    expect(send.mock.calls[0]![0].input).toEqual({
      QueueUrl: 'https://sqs/tagging',
      MessageBody: '{"photoId":"p1"}',
    });
    expect(send.mock.calls[1]![0].input).toMatchObject({
      QueueUrl: 'https://sqs/solve.fifo',
      MessageBody: '{"galleryId":"g1"}',
      MessageGroupId: 'g1',
      MessageDeduplicationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('does nothing without queues (local development)', async () => {
    const send = vi.fn();
    const queue = sqsTaggingQueue({ send } as never, taggingQueueUrlsFromEnv({}));
    await queue.photoProcessed('p1');
    await queue.requestSolve('g1');
    await queue.fingerprintPhotos(['p1']);
    expect(send).not.toHaveBeenCalled();
  });

  it('asks for fingerprints in batches of 10, flagged so photos are not re-read', async () => {
    const send = vi.fn().mockResolvedValue({});
    const queue = sqsTaggingQueue(
      { send } as never,
      taggingQueueUrlsFromEnv({ TAGGING_QUEUE_URL: 'https://sqs/tagging' }),
    );
    await queue.fingerprintPhotos(Array.from({ length: 12 }, (_, i) => `p${i}`));
    expect(send.mock.calls.map(([c]) => c.input.Entries.length)).toEqual([10, 2]);
    expect(send.mock.calls[0]![0].input.Entries[0]).toEqual({
      Id: '0',
      MessageBody: '{"photoId":"p0","fingerprint":true}',
    });
    send.mockResolvedValueOnce({ Failed: [{ Id: '0' }] });
    await expect(queue.fingerprintPhotos(['p1'])).rejects.toThrow('Failed to queue 1 photo(s)');
  });
});
