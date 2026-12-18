import { describe, expect, it } from 'vitest';
import { prominentRiders } from './gallery-photos';
import {
  compareBibs,
  fitsPlate,
  learnWords,
  needsTag,
  plateNumbers,
  rankHints,
  searchRoster,
  teamWordOn,
  words,
  type RosterRider,
} from './tag-hints';

const rider = (bib: string, fullName: string, team: string | null = null): RosterRider => ({
  participantId: `p${bib}`,
  bib,
  fullName,
  team,
  raceName: 'Master Men 35+',
});

const ROSTER = [
  rider('219', 'Sam Racer', 'MIDWEEK CYCLING'),
  rider('250', 'Alex Rider', 'MIDWEEK CYCLING'),
  rider('204', 'Pat Guelph', 'GUELPH CYCLING CLUB'),
  rider('441', 'Jo Peterborough', 'PETERBOROUGH CYCLING CLUB'),
  rider('468', 'Kim Wildrock', 'WILD ROCK OUTFITTERS'),
  rider('235', 'Lee Colour', 'VELO COLOUR'),
  rider('21', 'Max Short'),
];

describe('helpers', () => {
  it('orders plates as numbers', () => {
    expect(['219', '21', '1001', 'A2', '204'].sort(compareBibs)).toEqual([
      '21',
      '204',
      '219',
      '1001',
      'A2',
    ]);
    expect(compareBibs('7', '7')).toBe(0);
  });

  it('finds number-like reads and fits them to plates', () => {
    expect(plateNumbers(['2', 'F2C 21', '#219', 'MIDWEEK', '12345'])).toEqual(['2', '21', '219']);
    expect(fitsPlate('21', '219')).toBe(true);
    expect(fitsPlate('29', '219')).toBe(true);
    expect(fitsPlate('92', '219')).toBe(false);
    expect(fitsPlate('', '219')).toBe(false);
  });

  it('matches jersey words to team names, allowing for OCR run-ons', () => {
    expect(words('gcc Guelph, Cycling 2 a')).toEqual(['GCC', 'GUELPH', 'CYCLING']);
    expect(teamWordOn(words('WILDIIROCK'), 'WILD ROCK OUTFITTERS')).toBe('WILD');
    expect(teamWordOn(words('HI MIDWEEK'), 'MIDWEEK CYCLING')).toBe('MIDWEEK');
    expect(teamWordOn(words('XGUELPHX'), 'GUELPH CYCLING CLUB')).toBe('GUELPH');
    // A bike brand isn't a team: "VELO" only counts as a word or a word's start.
    expect(teamWordOn(words('cervelo'), 'VELO COLOUR')).toBeNull();
    // Words like "cycling" say nothing.
    expect(teamWordOn(words('CYCLING CLUB'), 'GUELPH CYCLING CLUB')).toBeNull();
    expect(teamWordOn(words('MIDWEEK'), null)).toBeNull();
  });

  it('learns distinctive words from confirmed photos', () => {
    const learned = learnWords(
      [
        { participantId: 'p441', texts: ['WILDROCK 441', 'SHIMANO'] },
        { participantId: 'p441', texts: ['WILD ROCK GCC'] },
        { participantId: 'a', texts: ['SHIMANO'] },
        { participantId: 'b', texts: ['SHIMANO'] },
        { participantId: 'c', texts: ['SHIMANO'] },
      ],
      3,
    );
    // Seen on 4 riders: says nothing. Short words are dropped too.
    expect([...learned.get('p441')!].sort()).toEqual(['ROCK', 'WILD', 'WILDROCK']);
    expect(learned.get('a')!.size).toBe(0);
  });
});

describe('rankHints', () => {
  it('combines a partial plate and the jersey on the same rider', () => {
    const hints = rankHints(ROSTER, [{ texts: ['2', 'MIDWEEK'], looks: [] }], new Map(), new Set());
    // Both Midweek riders have a 2 in their plate; a lone "2" (21, 204, 235) isn't enough.
    expect(hints.map((h) => [h.rider.bib, h.reasons])).toEqual([
      ['219', ['"2" on plate', 'MIDWEEK jersey']],
      ['250', ['"2" on plate', 'MIDWEEK jersey']],
    ]);
  });

  it("doesn't combine evidence from different riders in the photo", () => {
    const hints = rankHints(
      ROSTER,
      [
        { texts: ['2'], looks: [] },
        { texts: ['MIDWEEK'], looks: [] },
        { texts: ['MIDWEEK'], looks: [] }, // a second Midweek rider: no better
      ],
      new Map(),
      new Set(),
    );
    // MIDWEEK alone is worth a suggestion for both Midweek riders; the "2" adds nothing.
    expect(hints.map((h) => [h.rider.bib, h.score])).toEqual([
      ['219', 2],
      ['250', 2],
    ]);
  });

  it('uses whole and partial plates, learned words and looks, and skips tagged riders', () => {
    const learned = new Map([['p441', new Set(['WILDROCK'])]]);
    const hints = rankHints(
      ROSTER,
      [
        { texts: ['468'], looks: [] },
        { texts: ['WILDROCK'], looks: [{ participantId: 'p441', similarity: 0.5 }] },
        { texts: ['20'], looks: [{ participantId: 'p235', similarity: 0.2 }] },
      ],
      learned,
      new Set(['p468']),
    );
    expect(hints.map((h) => [h.rider.bib, h.reasons])).toEqual([
      ['441', ['WILDROCK jersey, like their other photos', 'looks like them']],
      ['204', ['"20" on plate']],
      ['250', ['"20" on plate']], // digits in order: 2…0
    ]);
    // An exact plate beats a partial one.
    const exact = rankHints(ROSTER, [{ texts: ['19', '219'], looks: [] }], new Map(), new Set());
    expect(exact[0]).toMatchObject({ rider: { bib: '219' }, reasons: ['plate 219'], score: 6 });
    expect(rankHints(ROSTER, [], new Map(), new Set())).toEqual([]);
  });
});

describe('searchRoster', () => {
  const hints = rankHints(ROSTER, [{ texts: ['2', 'MIDWEEK'], looks: [] }], new Map(), new Set());

  it('shows the suggestions in an empty box', () => {
    expect(searchRoster(ROSTER, '  ', hints, new Set()).map((o) => o.rider.bib)).toEqual([
      '219',
      '250',
    ]);
    // Tagged since the suggestions were made: gone.
    expect(searchRoster(ROSTER, '', hints, new Set(['p219'])).map((o) => o.rider.bib)).toEqual([
      '250',
    ]);
  });

  it('lists plates starting with what you type, suggestions first', () => {
    const options = searchRoster(ROSTER, '2', hints, new Set(['p204']));
    expect(options.map((o) => o.rider.bib)).toEqual(['219', '250', '21', '235']);
    expect(options[0]!.reasons).toEqual(['"2" on plate', 'MIDWEEK jersey']);
    expect(options[2]!.reasons).toEqual([]);
    expect(searchRoster(ROSTER, '#44', [], new Set()).map((o) => o.rider.bib)).toEqual(['441']);
    // Typed in full, a plate beats the suggestions (Enter tags what was typed).
    expect(searchRoster(ROSTER, '21', hints, new Set()).map((o) => o.rider.bib)).toEqual([
      '21',
      '219',
    ]);
    expect(searchRoster(ROSTER, '9', [], new Set())).toEqual([]);
  });

  it('searches names and teams when you type letters', () => {
    expect(searchRoster(ROSTER, 'wild', [], new Set()).map((o) => o.rider.bib)).toEqual(['468']);
    expect(searchRoster(ROSTER, 'midweek', [], new Set(), 1).map((o) => o.rider.bib)).toEqual([
      '219',
    ]);
    expect(searchRoster(ROSTER, 'max', [], new Set()).map((o) => o.rider.bib)).toEqual(['21']);
  });

  it('breaks ties between waves by race name', () => {
    const twins = [
      { ...rider('7', 'B'), participantId: 'b', raceName: 'Wave B' },
      { ...rider('7', 'A'), participantId: 'a', raceName: 'Wave A' },
    ];
    expect(searchRoster(twins, '7', [], new Set()).map((o) => o.rider.raceName)).toEqual([
      'Wave A',
      'Wave B',
    ]);
  });
});

describe('needsTag', () => {
  it('counts riders, leaving out small ones in the background', () => {
    const box = (w: number, h: number) => ({ w, h });
    expect(prominentRiders([box(0.4, 0.8), box(0.3, 0.5), box(0.1, 0.2), box(0, 0)])).toBe(2);
    expect(prominentRiders([])).toBe(0);
  });

  it('flags untagged photos, suggestions to review, and riders left untagged', () => {
    const tag = (state: string) => ({ state });
    expect(needsTag({ tags: [], riders: 0 })).toBe(true);
    expect(needsTag({ tags: [tag('possible')], riders: 1 })).toBe(true);
    expect(needsTag({ tags: [tag('confirmed')], riders: 2 })).toBe(true);
    expect(needsTag({ tags: [tag('confirmed'), tag('auto')], riders: 2 })).toBe(false);
    // Tagged by hand where the tagger saw nobody: done.
    expect(needsTag({ tags: [tag('confirmed')], riders: 0 })).toBe(false);
  });
});
