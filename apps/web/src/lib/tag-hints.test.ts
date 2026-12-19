import { describe, expect, it } from 'vitest';
import { prominentRiders } from './gallery-photos';
import {
  compareBibs,
  fitsPlate,
  flagTeammates,
  hasSuggestions,
  learnWords,
  linkByPlate,
  loneRider,
  needsTag,
  paddedCrop,
  pickRefs,
  plateNumbers,
  rankHints,
  searchRoster,
  teamWordOn,
  words,
  type RosterRider,
  type StripCandidate,
  type StripFigure,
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
    // A short team word only counts as a word or a word's start, not inside another.
    expect(teamWordOn(words('PROTREK'), 'TREK FACTORY')).toBeNull();
    // Words like "cycling" say nothing.
    expect(teamWordOn(words('CYCLING CLUB'), 'GUELPH CYCLING CLUB')).toBeNull();
    expect(teamWordOn(words('MIDWEEK'), null)).toBeNull();
  });

  it('matches French team names, accents or not', () => {
    expect(words('Équipe Vélo Québec')).toEqual(['EQUIPE', 'VELO', 'QUEBEC']);
    expect(teamWordOn(words('QUEBEC'), 'Équipe Vélo Québec')).toBe('QUEBEC');
    expect(teamWordOn(words('Vélo Québec'), 'Club Cycliste de Lévis')).toBeNull();
    expect(teamWordOn(words('LEVIS'), 'Club Cycliste de Lévis')).toBe('LEVIS');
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

  it('ignores course tape behind riders, however the reads break it up', () => {
    // Shimano course tape crossing four riders, read a little differently each time: no one
    // spelling is on more than one rider, but together they're on all four.
    const learned = learnWords([
      { participantId: 'p450', texts: ['SHIMANR', '450'] },
      { participantId: 'p259', texts: ['SHIMAN', 'MIDWEEK'] },
      { participantId: 'p467', texts: ['SHIMAIK', 'CAPITAL'] },
      { participantId: 'p455', texts: ['SHIM', 'MIDWEEK CYCLING'] },
      { participantId: 'p204', texts: ['GUELPH', 'GUELPH CLUB'] },
    ]);
    expect([...learned.values()].flatMap((set) => [...set]).sort()).toEqual([
      'CAPITAL',
      'CLUB',
      'CYCLING',
      'GUELPH',
      'MIDWEEK',
      'MIDWEEK',
    ]);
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

  it('shows nothing in an empty box (suggestions are in the strip)', () => {
    expect(searchRoster(ROSTER, '  ', hints, new Set())).toEqual([]);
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

describe('the Could be strip', () => {
  const candidate = (bib: string, team: string | null): StripCandidate => ({
    rider: rider(bib, `Rider ${bib}`, team),
    reasons: [],
    tagId: null,
    sameTeamAs: null,
    refs: [],
  });

  it('flags candidates on the same team: same kit, look closer', () => {
    const flagged = flagTeammates([
      candidate('219', 'Midweek Cycling'),
      candidate('441', 'Peterborough'),
      candidate('250', 'MIDWEEK CYCLING'),
      candidate('21', null),
    ]);
    expect(flagged.map((c) => c.sameTeamAs)).toEqual(['250', null, '219', null]);
  });

  it('picks the biggest crops of each rider, one per photo, never the photo being tagged', () => {
    const seen = [
      { participantId: 'a', riderId: 'r1', photoId: 'p1', area: 0.1 },
      { participantId: 'a', riderId: 'r2', photoId: 'p2', area: 0.3 },
      { participantId: 'a', riderId: 'r3', photoId: 'p2', area: 0.2 }, // same photo again
      { participantId: 'a', riderId: 'r4', photoId: 'here', area: 0.9 },
      { participantId: 'a', riderId: 'r5', photoId: 'p3', area: 0.05 },
      { participantId: 'a', riderId: 'r6', photoId: 'p4', area: 0.01 },
      { participantId: 'b', riderId: 'r7', photoId: 'p1', area: 0.2 },
    ];
    const refs = pickRefs(seen, 'here');
    expect(refs.get('a')).toEqual(['r2', 'r1', 'r5']);
    expect(refs.get('b')).toEqual(['r7']);
  });

  it('puts a photo in "Has suggestions" when it needs a tag and there is a guess', () => {
    const figure: StripFigure = {
      riderId: 'r',
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      candidates: [candidate('219', null)],
    };
    const photo = (needsTag: boolean, states: string[] = []) => ({
      needsTag,
      tags: states.map((state) => ({ state })),
    });
    expect(hasSuggestions(photo(true), [figure])).toBe(true);
    expect(hasSuggestions(photo(true, ['possible']), undefined)).toBe(true);
    expect(hasSuggestions(photo(true), [{ ...figure, candidates: [] }])).toBe(false);
    expect(hasSuggestions(photo(true), undefined)).toBe(false);
    expect(hasSuggestions(photo(false), [figure])).toBe(false);
  });

  it('crops a rider with room around them, inside the photo', () => {
    const image = { width: 1000, height: 500 };
    expect(paddedCrop(image, { x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, 0.1)).toEqual({
      left: 150,
      top: 75,
      width: 600,
      height: 300,
    });
    // At the edges: clipped to the photo.
    expect(paddedCrop(image, { x: 0, y: 0.5, w: 1, h: 0.5 })).toEqual({
      left: 0,
      top: 230,
      width: 1000,
      height: 270,
    });
  });
});

describe('linkByPlate', () => {
  it('ties a tag without a box to the one box whose plate reads its number', () => {
    const ocr = (...texts: string[]) => texts.map((text) => ({ text }));
    const figures = [
      { id: 'big', ocr: ocr('estro') },
      { id: 'small', ocr: ocr('20g', '#204', 'GCC') },
      { id: 'twin', ocr: ocr('441') },
      { id: 'twin2', ocr: ocr('441') },
      { id: 'unread', ocr: null },
    ];
    const tag = (bib: string, detectedRiderId: string | null = null) => ({ bib, detectedRiderId });
    const links = linkByPlate(figures, [tag('204'), tag('441'), tag('219'), tag('204', 'big')]);
    expect([...links].map(([id, t]) => [id, t.bib])).toEqual([['small', '204']]);
  });
});

describe('loneRider', () => {
  const fig = (id: string, w: number, h = 0.5) => ({ id, bbox: { x: 0, y: 0, w, h } });
  it('is the one prominent rider, with smaller ones in the background', () => {
    expect(loneRider([fig('back', 0.1), fig('front', 0.4)])?.id).toBe('front');
  });
  it('is no one when two riders are about the same size, or there are none', () => {
    expect(loneRider([fig('a', 0.3), fig('b', 0.25)])).toBeUndefined();
    expect(loneRider([])).toBeUndefined();
  });
});
