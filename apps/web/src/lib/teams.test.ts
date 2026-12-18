import { describe, expect, it } from 'vitest';
import { teamOptions, teamSlug } from './teams';

describe('teams', () => {
  it('makes URL keys that ignore case, accents and punctuation', () => {
    expect(teamSlug("BATEMAN'S BIKE CO PB CLOUD 9 AV")).toBe('batemans-bike-co-pb-cloud-9-av');
    expect(teamSlug('GCC - Royal City Racing')).toBe('gcc-royal-city-racing');
    expect(teamSlug('VÉLOCOLOUR')).toBe('velocolour');
    expect(teamSlug(' - ')).toBe('');
    expect(teamSlug(null)).toBe('');
  });

  it('lists teams by name with rider counts, merging spellings', () => {
    expect(
      teamOptions([
        { team: 'Midweek Cycling' },
        { team: 'MIDWEEK CYCLING' },
        { team: 'MIDWEEK CYCLING ' },
        { team: 'Alegro Racing' },
        { team: null },
        { team: '-' },
      ]),
    ).toEqual([
      { slug: 'alegro-racing', label: 'Alegro Racing', riders: 1 },
      { slug: 'midweek-cycling', label: 'MIDWEEK CYCLING', riders: 3 },
    ]);
  });
});
