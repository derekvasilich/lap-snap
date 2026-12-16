import { describe, expect, it } from 'vitest';
import { slugify, uniqueSlug } from './slug';

describe('slugify', () => {
  it.each([
    ["2025 Hardwood 'Cross O-Cup p/b Trek", '2025-hardwood-cross-o-cup-p-b-trek'],
    ['Men 1/2/3/4 (Men)', 'men-1-2-3-4-men'],
    ['Défi Vélo Québec', 'defi-velo-quebec'],
    ['  --Elite   Women--  ', 'elite-women'],
    ['!!!', 'untitled'],
  ])('%s → %s', (input, slug) => {
    expect(slugify(input)).toBe(slug);
  });

  it('truncates without a trailing hyphen', () => {
    expect(slugify('abc def', 4)).toBe('abc');
  });
});

describe('uniqueSlug', () => {
  it('appends a counter when taken', () => {
    expect(uniqueSlug('elite', new Set())).toBe('elite');
    expect(uniqueSlug('elite', new Set(['elite', 'elite-2']))).toBe('elite-3');
  });
});
