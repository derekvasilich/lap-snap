import { describe, expect, it, vi } from 'vitest';
import { PART_ATTEMPTS, isJpeg, runPool, uploadPhoto, type UploadTransport } from './upload-client';

const PART = 4;

function fakeTransport(overrides: Partial<UploadTransport> = {}) {
  const posts: { path: string; body: unknown }[] = [];
  const transport: UploadTransport = {
    async post<T>(path: string, body: unknown) {
      posts.push({ path, body });
      if (path === '/api/uploads') {
        return {
          kind: 'upload',
          key: 'originals/g/k.jpg',
          uploadId: 'u1',
          partSize: PART,
          urls: ['url-1', 'url-2', 'url-3'],
        } as T;
      }
      if (path === '/api/uploads/complete') return { photoId: 'p1', duplicate: false } as T;
      return { ok: true } as T;
    },
    async putPart(url, body, onProgress) {
      onProgress(body.size / 2);
      return `"etag-${url}"`;
    },
    sha256: async () => 'a'.repeat(64),
    sleep: vi.fn(async () => {}),
    ...overrides,
  };
  return { transport, posts };
}

const file = (size: number, name = 'IMG_0001.JPG') =>
  new File([new Uint8Array(size)], name, { type: 'image/jpeg' });

describe('isJpeg', () => {
  it('accepts JPEGs by type or extension', () => {
    expect(isJpeg({ name: 'a.png', type: 'image/jpeg' })).toBe(true);
    expect(isJpeg({ name: 'A.JPEG', type: '' })).toBe(true);
    expect(isJpeg({ name: 'raw.CR3', type: '' })).toBe(false);
    expect(isJpeg({ name: 'a.png', type: 'image/png' })).toBe(false);
  });
});

describe('uploadPhoto', () => {
  it('uploads each part, reports progress and completes with the ETags in order', async () => {
    const { transport, posts } = fakeTransport();
    const progress: [string, number][] = [];
    const outcome = await uploadPhoto(transport, 'g', file(10), (phase, f) =>
      progress.push([phase, f]),
    );
    expect(outcome).toEqual({ kind: 'uploaded', photoId: 'p1' });
    expect(posts[0]).toEqual({
      path: '/api/uploads',
      body: {
        galleryId: 'g',
        filename: 'IMG_0001.JPG',
        size: 10,
        sha256: 'a'.repeat(64),
        contentType: 'image/jpeg',
      },
    });
    expect(posts[1]!.body).toMatchObject({
      key: 'originals/g/k.jpg',
      uploadId: 'u1',
      parts: [
        { partNumber: 1, etag: '"etag-url-1"' },
        { partNumber: 2, etag: '"etag-url-2"' },
        { partNumber: 3, etag: '"etag-url-3"' },
      ],
    });
    expect(progress[0]).toEqual(['hashing', 0]);
    expect(progress).toContainEqual(['uploading', 0.2]); // half of part 1 (2 of 10 bytes)
    expect(progress.at(-1)).toEqual(['finishing', 1]);
  });

  it('skips files the gallery already has', async () => {
    const { transport, posts } = fakeTransport({
      post: async <T>() => ({ kind: 'duplicate', photoId: 'p0' }) as T,
    });
    expect(await uploadPhoto(transport, 'g', file(3), () => {})).toEqual({
      kind: 'duplicate',
      photoId: 'p0',
    });
    expect(posts).toHaveLength(0);
  });

  it('reports a duplicate found while completing', async () => {
    const base = fakeTransport().transport;
    const { transport } = fakeTransport({
      post: async <T>(path: string, body: unknown) =>
        path === '/api/uploads/complete'
          ? ({ photoId: 'p0', duplicate: true } as T)
          : base.post<T>(path, body),
    });
    expect(await uploadPhoto(transport, 'g', file(3), () => {})).toEqual({
      kind: 'duplicate',
      photoId: 'p0',
    });
  });

  it('retries a failed part with backoff', async () => {
    let calls = 0;
    const { transport } = fakeTransport({
      putPart: async () => {
        calls++;
        if (calls < 3) throw new Error('flaky');
        return '"ok"';
      },
    });
    await uploadPhoto(transport, 'g', file(10), () => {});
    expect(transport.sleep).toHaveBeenNthCalledWith(1, 500);
    expect(transport.sleep).toHaveBeenNthCalledWith(2, 1000);
  });

  it('aborts the multipart upload when a part keeps failing', async () => {
    const { transport, posts } = fakeTransport({
      putPart: vi.fn(async () => {
        throw new Error('offline');
      }),
    });
    await expect(uploadPhoto(transport, 'g', file(10), () => {})).rejects.toThrow('offline');
    expect(transport.putPart).toHaveBeenCalledTimes(PART_ATTEMPTS);
    expect(posts.at(-1)).toEqual({
      path: '/api/uploads/abort',
      body: { galleryId: 'g', key: 'originals/g/k.jpg', uploadId: 'u1' },
    });
  });

  it('still reports the original error if aborting fails too', async () => {
    const base = fakeTransport().transport;
    const { transport } = fakeTransport({
      post: async <T>(path: string, body: unknown) => {
        if (path === '/api/uploads') return base.post<T>(path, body);
        throw new Error(path === '/api/uploads/abort' ? 'abort failed' : 'incomplete');
      },
    });
    await expect(uploadPhoto(transport, 'g', file(3), () => {})).rejects.toThrow('incomplete');
  });
});

describe('runPool', () => {
  it('runs every item with bounded concurrency', async () => {
    let running = 0;
    let peak = 0;
    const done: number[] = [];
    await runPool([1, 2, 3, 4, 5], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      done.push(n);
      running--;
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
  });

  it('does nothing for an empty list', async () => {
    const task = vi.fn();
    await runPool([], 3, task);
    expect(task).not.toHaveBeenCalled();
  });
});
