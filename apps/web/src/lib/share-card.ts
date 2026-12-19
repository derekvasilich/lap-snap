/**
 * Share cards: a rider's photo with their result on it, sized for Instagram Stories (9:16) and
 * posts (4:5). Pure layout and wording; the image itself is drawn by the share route.
 */
import { formatEventDate, ordinal } from './format';

export type ShareFormat = 'story' | 'post';
export const SHARE_FORMATS: readonly ShareFormat[] = ['story', 'post'];

/** Card size, and the photo area at the top of it (the rest is the result panel). */
export const CARD_SIZES: Record<
  ShareFormat,
  { width: number; height: number; photoHeight: number }
> = {
  story: { width: 1080, height: 1920, photoHeight: 1350 },
  post: { width: 1080, height: 1350, photoHeight: 900 },
};

export function shareFormat(value: string | null | undefined): ShareFormat {
  return value === 'post' ? 'post' : 'story';
}

export interface ShareRider {
  fullName: string;
  bib: string;
  raceName: string;
  eventName: string;
  startsOn: string;
  photographerName: string;
  lapNumber: number | null;
  expectedLaps: number | null;
  positionAtCapture: number | null;
  status: string;
  finalPlace: number | null;
}

export interface ShareText {
  /** The big line: "5th · Lap 3 of 5". */
  headline: string;
  /** "Robert Meneguzzi #219" */
  rider: string;
  /** "Master Men 35+ · Christie Cross" */
  race: string;
  /** "Finished 8th · Sun, Oct 25, 2026" */
  detail: string;
  credit: string;
}

const FINAL: Record<string, string> = {
  dnf: 'DNF',
  dsq: 'DSQ',
  pulled: 'Pulled',
  lapped: 'Lapped',
};

export function shareText(r: ShareRider): ShareText {
  const lap =
    r.lapNumber != null
      ? `Lap ${r.lapNumber}${r.expectedLaps ? ` of ${r.expectedLaps}` : ''}`
      : null;
  const position = r.positionAtCapture != null ? ordinal(r.positionAtCapture) : null;
  const finished =
    r.status === 'finished' && r.finalPlace != null
      ? `Finished ${ordinal(r.finalPlace)}`
      : (FINAL[r.status] ?? null);
  const during = [position, lap].filter(Boolean).join(' · ');
  // Without lap data the final place leads, so it isn't repeated below.
  const placed = r.status === 'finished' && r.finalPlace != null;
  const headline = during || (placed ? ordinal(r.finalPlace!) : r.raceName);
  return {
    headline,
    rider: `${r.fullName} #${r.bib}`,
    race: `${r.raceName} · ${r.eventName}`,
    detail: [during || !placed ? finished : null, formatEventDate(r.startsOn)]
      .filter(Boolean)
      .join(' · '),
    credit: `Photo: ${r.photographerName}`,
  };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How much of the crop's height the rider should fill when there's room to zoom. */
const RIDER_FILL = 0.55;

/**
 * The part of the photo to show, in source pixels: the photo area's shape, centred on the rider
 * and kept inside the image. Zooms in on a small rider, but never past the source's own pixels
 * (no upscaling) and never further out than the whole image allows.
 *
 * @param rider the rider's box, 0..1 of the image (null: centre of the photo)
 * @param outHeight the photo area's height on the card, in pixels
 */
export function cropAround(
  image: { width: number; height: number },
  rider: Box | null,
  aspect: number,
  outHeight: number,
): { left: number; top: number; width: number; height: number } {
  const maxHeight = Math.min(image.height, image.width / aspect);
  const wanted = rider ? (rider.h * image.height) / RIDER_FILL : maxHeight;
  const height = Math.min(maxHeight, Math.max(wanted, Math.min(outHeight, maxHeight)));
  const w = Math.min(Math.round(height * aspect), image.width);
  const h = Math.min(Math.round(height), image.height);
  const cx = rider ? (rider.x + rider.w / 2) * image.width : image.width / 2;
  const cy = rider ? (rider.y + rider.h / 2) * image.height : image.height / 2;
  const clamp = (v: number, max: number) => Math.min(Math.max(Math.round(v), 0), max);
  return {
    left: clamp(cx - w / 2, image.width - w),
    top: clamp(cy - h / 2, image.height - h),
    width: w,
    height: h,
  };
}
