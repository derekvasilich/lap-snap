/**
 * Browser side of photo uploads: hash, start, PUT each part straight to S3, complete.
 * Network calls are injected so the flow is unit-testable.
 */
import type { CompleteUploadResult, CompletedPart, StartUploadResult } from './uploads';

export const UPLOAD_CONCURRENCY = 3;
export const PART_ATTEMPTS = 4;

export interface UploadTransport {
  /** POST JSON to one of our upload APIs; throws `Error(message)` on failure. */
  post<T>(path: string, body: unknown): Promise<T>;
  /** PUT one part to a presigned URL, reporting bytes sent; resolves with the ETag. */
  putPart(url: string, body: Blob, onProgress: (sent: number) => void): Promise<string>;
  sha256(file: Blob): Promise<string>;
  sleep(ms: number): Promise<void>;
}

export type UploadPhase = 'hashing' | 'uploading' | 'finishing';

export type UploadOutcome =
  { kind: 'uploaded'; photoId: string } | { kind: 'duplicate'; photoId: string };

export function isJpeg(file: { name: string; type: string }): boolean {
  return file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name);
}

async function withRetries<T>(
  transport: UploadTransport,
  attempt: () => Promise<T>,
  attempts = PART_ATTEMPTS,
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await attempt();
    } catch (err) {
      if (i >= attempts) throw err;
      await transport.sleep(500 * 2 ** (i - 1));
    }
  }
}

/** Upload one photo to a gallery. `onProgress` gets the phase and a 0..1 fraction. */
export async function uploadPhoto(
  transport: UploadTransport,
  galleryId: string,
  file: File,
  onProgress: (phase: UploadPhase, fraction: number) => void,
): Promise<UploadOutcome> {
  onProgress('hashing', 0);
  const sha256 = await transport.sha256(file);
  const meta = { galleryId, filename: file.name, size: file.size, sha256 };
  const started = await transport.post<StartUploadResult>('/api/uploads', {
    ...meta,
    contentType: 'image/jpeg',
  });
  if (started.kind === 'duplicate') return { kind: 'duplicate', photoId: started.photoId };

  const { key, uploadId, partSize, urls } = started;
  const sentByPart = new Array<number>(urls.length).fill(0);
  const report = () =>
    onProgress('uploading', sentByPart.reduce((a, b) => a + b, 0) / Math.max(file.size, 1));
  report();
  try {
    const parts: CompletedPart[] = [];
    for (const [i, url] of urls.entries()) {
      const body = file.slice(i * partSize, (i + 1) * partSize);
      const etag = await withRetries(transport, () => {
        sentByPart[i] = 0;
        return transport.putPart(url, body, (sent) => {
          sentByPart[i] = sent;
          report();
        });
      });
      sentByPart[i] = body.size;
      report();
      parts.push({ partNumber: i + 1, etag });
    }
    onProgress('finishing', 1);
    const done = await transport.post<CompleteUploadResult>('/api/uploads/complete', {
      ...meta,
      key,
      uploadId,
      parts,
    });
    return { kind: done.duplicate ? 'duplicate' : 'uploaded', photoId: done.photoId };
  } catch (err) {
    await transport.post('/api/uploads/abort', { galleryId, key, uploadId }).catch(() => {});
    throw err;
  }
}

/** Run `task` over `items` with at most `limit` running at once. */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await task(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
