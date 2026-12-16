/**
 * Camera metadata from a photo. Capture time is kept as the camera wrote it (local wall-clock
 * time, often with no zone): the timing solver later works out each camera's clock offset.
 */
import exifr from 'exifr';
import { localTimeToEpochMs } from '@lapsnap/core';

export interface PhotoMetadata {
  /** "2025-10-05T10:12:33.450" — camera wall-clock time, no zone. */
  capturedAtRaw: string | null;
  /** "-04:00" when the camera records its UTC offset. */
  capturedAtOffset: string | null;
  cameraModel: string | null;
  cameraSerial: string | null;
}

const TAGS = [
  'DateTimeOriginal',
  'SubSecTimeOriginal',
  'OffsetTimeOriginal',
  'Make',
  'Model',
  'BodySerialNumber',
  'SerialNumber',
  'InternalSerialNumber',
];

export function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim().replace(/\0+$/, '');
  if (typeof value === 'number') return String(value);
  return null;
}

/** "2025:10:05 10:12:33" + "45" → "2025-10-05T10:12:33.450" */
export function exifDateTime(dateTime: string | null, subSec: string | null): string | null {
  const match = dateTime && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(dateTime);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  if (y === '0000') return null;
  const ms = (subSec ?? '').replace(/\D/g, '').padEnd(3, '0').slice(0, 3);
  return `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}`;
}

export async function readPhotoMetadata(image: Uint8Array): Promise<PhotoMetadata> {
  let tags: Record<string, unknown> | undefined;
  try {
    // reviveValues: false keeps dates as the camera's strings (no server time-zone guessing).
    tags = await exifr.parse(Buffer.from(image), { reviveValues: false, pick: TAGS });
  } catch {
    tags = undefined;
  }
  const make = text(tags?.Make);
  const model = text(tags?.Model);
  const offset = text(tags?.OffsetTimeOriginal);
  return {
    capturedAtRaw: exifDateTime(text(tags?.DateTimeOriginal), text(tags?.SubSecTimeOriginal)),
    capturedAtOffset: offset && /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : null,
    cameraModel:
      model && make && !model.startsWith(make.split(' ')[0]!) ? `${make} ${model}` : model,
    cameraSerial:
      text(tags?.BodySerialNumber) ?? text(tags?.SerialNumber) ?? text(tags?.InternalSerialNumber),
  };
}

/**
 * First estimate of the true capture instant: the camera's offset if it recorded one,
 * otherwise the event's time zone. The timing solver refines this per camera.
 */
export function estimateCaptureMs(
  meta: Pick<PhotoMetadata, 'capturedAtRaw' | 'capturedAtOffset'>,
  timeZone: string,
): number | null {
  if (!meta.capturedAtRaw) return null;
  const [date, time] = meta.capturedAtRaw.split('T') as [string, string];
  const [h, m, s] = time.split(':').map(Number) as [number, number, number];
  const seconds = h * 3600 + m * 60 + s;
  if (meta.capturedAtOffset) {
    const sign = meta.capturedAtOffset.startsWith('-') ? -1 : 1;
    const [oh, om] = meta.capturedAtOffset.slice(1).split(':').map(Number) as [number, number];
    const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
    return Date.UTC(y, mo - 1, d) + Math.round(seconds * 1000) - sign * (oh * 60 + om) * 60_000;
  }
  return localTimeToEpochMs(date, seconds, timeZone);
}
