import { describe, expect, it } from 'vitest';
import { isYouthEvent, isYouthRace } from './youth';

describe('isYouthRace', () => {
  it.each([
    'U13 Boys',
    'U17 Girls',
    'U-15 Mixed',
    'Under 11',
    'Junior Men 17-18',
    'Juniors',
    'Jr Expert',
    'Youth Beginner',
    'Kids Race',
    'Minime filles',
    'Cadet garçons',
    'Juvénile',
    'Men 15-16',
    'Women 10–14',
    'NICA Varsity',
    'High School JV',
    'moins de 15 ans',
    'U 20 Open',
    'U20 Men',
  ])('%s is youth', (name) => expect(isYouthRace(name)).toBe(true));

  it.each([
    'Cat A',
    'Cat B Women',
    'Master Men 35+',
    'Master Women 55+',
    'Single Speed',
    'Gender Diverse',
    'Cat 1-2',
    'Cat 3-4 Men',
    'U23 Men',
    'Elite Women',
    'Men 40-49',
    'Category 5',
  ])('%s is not', (name) => expect(isYouthRace(name)).toBe(false));
});

describe('isYouthEvent', () => {
  it.each([
    'Earl Of March High School Invitational',
    'OFSAA Secondary School Championships',
    'NICA Ontario League Race 2',
    'École secondaire du Mont-Bleu',
    'Grades 7 to 12 Mountain Bike Day',
  ])('%s is youth', (name) => expect(isYouthEvent(name)).toBe(true));

  it.each(['Ontario Cup Juniors', 'Christie Cross', 'Crank the Shield - Stage 1'])(
    '%s is not',
    (name) => expect(isYouthEvent(name)).toBe(false),
  );
});
