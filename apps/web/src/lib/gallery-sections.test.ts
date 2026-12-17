import { describe, expect, it } from 'vitest';
import { sectionPhotos, WAVE_LEAD_MS, type Section, type WaveWindow } from './gallery-sections';

const at = (hhmm: string) => new Date(`2026-10-25T${hhmm}:00Z`);
const photo = (id: string, time: string | null) => ({ id, capturedAt: time ? at(time) : null });
const waves: WaveWindow[] = [
  { label: 'Wave 2', detail: 'Cat B', startAt: at('11:00') },
  { label: 'Wave 1', detail: 'Cat C', startAt: at('10:00') },
];
const ids = (sections: Section<ReturnType<typeof photo>>[]) =>
  sections.map((s) => [s.title, s.photos.map((p) => p.id)]);

describe('sectionPhotos', () => {
  it('puts each photo in the last wave that had started, counting the start line', () => {
    expect(WAVE_LEAD_MS).toBe(15 * 60_000);
    const sections = sectionPhotos(
      [
        photo('b1', '10:50'), // start line for wave 2
        photo('a1', '10:20'),
        photo('early', '09:30'),
        photo('a0', '09:46'), // start line for wave 1
        photo('b2', '11:40'),
      ],
      waves,
    );
    expect(ids(sections)).toEqual([
      ['Before racing', ['early']],
      ['Wave 1', ['a0', 'a1']],
      ['Wave 2', ['b1', 'b2']],
    ]);
    expect(sections[1]!.detail).toBe('Cat C');
  });

  it('puts photos without a capture time last', () => {
    expect(ids(sectionPhotos([photo('x', null), photo('a', '10:05')], waves))).toEqual([
      ['Wave 1', ['a']],
      ['More photos', ['x']],
    ]);
  });

  it('uses one untitled section with no wave times or no capture times', () => {
    const list = [photo('b', '10:05'), photo('a', '09:00')];
    expect(ids(sectionPhotos(list, []))).toEqual([[null, ['a', 'b']]]);
    expect(ids(sectionPhotos([photo('x', null), photo('y', null)], waves))).toEqual([
      [null, ['x', 'y']],
    ]);
    expect(sectionPhotos([], waves)).toEqual([]);
  });
});
