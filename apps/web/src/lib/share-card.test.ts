import { describe, expect, it } from 'vitest';
import { CARD_SIZES, cropAround, shareFormat, shareText, type ShareRider } from './share-card';

const rider: ShareRider = {
  fullName: 'Robert Meneguzzi',
  bib: '219',
  raceName: 'Master Men 35+',
  eventName: 'Christie Cross',
  startsOn: '2026-10-25',
  photographerName: 'Lauren Daniells',
  lapNumber: 3,
  expectedLaps: 5,
  positionAtCapture: 5,
  status: 'finished',
  finalPlace: 8,
};

describe('shareText', () => {
  it('leads with position and lap, then the rider, race and final result', () => {
    expect(shareText(rider)).toEqual({
      headline: '5th · Lap 3 of 5',
      rider: 'Robert Meneguzzi #219',
      race: 'Master Men 35+ · Christie Cross',
      detail: 'Finished 8th · Sun, Oct 25, 2026',
      credit: 'Photo: Lauren Daniells',
    });
  });

  it('copes with missing race data', () => {
    const noLaps = { ...rider, lapNumber: null, positionAtCapture: null };
    expect(shareText(noLaps)).toMatchObject({ headline: '8th', detail: 'Sun, Oct 25, 2026' });
    expect(shareText({ ...rider, expectedLaps: null }).headline).toBe('5th · Lap 3');
    expect(shareText({ ...rider, positionAtCapture: null }).headline).toBe('Lap 3 of 5');
    const dnf = { ...noLaps, status: 'dnf', finalPlace: null };
    expect(shareText(dnf)).toMatchObject({
      headline: 'Master Men 35+',
      detail: 'DNF · Sun, Oct 25, 2026',
    });
    expect(shareText({ ...dnf, status: 'unknown' }).detail).toBe('Sun, Oct 25, 2026');
  });
});

describe('shareFormat', () => {
  it('defaults to a story', () => {
    expect(shareFormat('post')).toBe('post');
    expect(shareFormat('story')).toBe('story');
    expect(shareFormat(null)).toBe('story');
    expect(shareFormat('banner')).toBe('story');
  });
});

describe('cropAround', () => {
  const { width, photoHeight } = CARD_SIZES.story;
  const aspect = width / photoHeight; // 4:5
  const big = { width: 6000, height: 4000 };

  it('zooms in on a small rider in a big original, centred on them', () => {
    const crop = cropAround(big, { x: 0.45, y: 0.45, w: 0.05, h: 0.1 }, aspect, photoHeight);
    // 10% of 4000px fills 55% of the crop, but never under the card's own 1350px.
    expect(crop.height).toBe(1350);
    expect(crop.width).toBe(1080);
    expect(crop.left + crop.width / 2).toBeCloseTo(0.475 * 6000, -1);
    expect(crop.top + crop.height / 2).toBeCloseTo(0.5 * 4000, -1);
  });

  it('frames a big rider with room around them', () => {
    const crop = cropAround(big, { x: 0.3, y: 0.2, w: 0.2, h: 0.5 }, aspect, photoHeight);
    expect(crop.height).toBe(Math.round((0.5 * 4000) / 0.55));
  });

  it('uses as much of a small preview as fits, without upscaling past it', () => {
    const preview = { width: 1600, height: 1067 };
    const crop = cropAround(preview, { x: 0.45, y: 0.4, w: 0.05, h: 0.1 }, aspect, photoHeight);
    expect(crop.height).toBe(1067);
    expect(crop.width).toBe(Math.round(1067 * aspect));
  });

  it('keeps the crop inside the image when the rider is at an edge', () => {
    const crop = cropAround(big, { x: 0.95, y: 0.9, w: 0.05, h: 0.1 }, aspect, photoHeight);
    expect(crop.left + crop.width).toBeLessThanOrEqual(6000);
    expect(crop.top + crop.height).toBeLessThanOrEqual(4000);
    const corner = cropAround(big, { x: 0, y: 0, w: 0.05, h: 0.1 }, aspect, photoHeight);
    expect(corner).toMatchObject({ left: 0, top: 0 });
  });

  it('centres on the photo when the rider’s position is unknown', () => {
    const portrait = { width: 3000, height: 4500 };
    const crop = cropAround(portrait, null, aspect, photoHeight);
    expect(crop).toEqual({ left: 0, top: 375, width: 3000, height: 3750 });
  });
});
