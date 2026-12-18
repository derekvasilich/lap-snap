import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  detectedRiders,
  events,
  galleries,
  galleryRaces,
  photos,
  photoTags,
  raceParticipants,
  races,
  type AnyDatabase,
  type OcrCandidate,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { listGalleryPhotos, tagPhotoByBib } from './gallery-photos';
import { upsertUser } from './photographer';
import { galleryRoster, photoTagHints } from './tag-hints-db';

let testDb: TestDatabase;
let db: AnyDatabase;
let owner: string;
let stranger: string;
let galleryId: string;
let eventId: string;
const rider: Record<string, string> = {}; // "wave/bib" → participant id
let seq = 0;

/** A kit fingerprint pointing mostly one way (768 numbers, like the tagger's). */
const kit = (direction: number) =>
  Array.from({ length: 768 }, (_, i) => (i === direction ? 1 : 0.01));

async function photo(): Promise<string> {
  seq++;
  const [row] = await db
    .insert(photos)
    .values({ galleryId, originalKey: `o/${seq}.jpg`, sha256: String(seq).padStart(64, '0') })
    .returning({ id: photos.id });
  return row!.id;
}

async function figure(photoId: string, direction: number, chest: string[] = []) {
  const ocr: OcrCandidate[] = chest.map((text) => ({ text, confidence: 0.9, region: 'chest' }));
  const [row] = await db
    .insert(detectedRiders)
    .values({
      photoId,
      bbox: { x: 0.1, y: 0.1, w: 0.3, h: 0.7 },
      ocrCandidates: ocr,
      embedding: kit(direction),
    })
    .returning({ id: detectedRiders.id });
  return row!.id;
}

async function tag(
  photoId: string,
  key: string,
  detectedRiderId: string | null,
  state: 'confirmed' | 'rejected' = 'confirmed',
) {
  await db.insert(photoTags).values({
    photoId,
    participantId: rider[key]!,
    detectedRiderId,
    source: 'manual',
    confidence: 1,
    state,
  });
}

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  owner = await upsertUser(db, { sub: 'hints-owner', email: 'h@example.com', name: null });
  stranger = await upsertUser(db, { sub: 'hints-other', email: 'o@example.com', name: null });
  const [event] = await db
    .insert(events)
    .values({
      slug: 'hints-cx',
      name: 'Hints CX',
      startsOn: '2026-10-18',
      discipline: 'cx',
      sourcePlatform: 'zone4',
    })
    .returning({ id: events.id });
  eventId = event!.id;
  const waves = await db
    .insert(races)
    .values([
      { eventId, slug: 'masters', name: 'Masters', sortOrder: 1 },
      { eventId, slug: 'cat-b', name: 'Cat B', sortOrder: 2 },
      { eventId, slug: 'juniors', name: 'Juniors', sortOrder: 3 },
    ])
    .returning({ id: races.id, slug: races.slug });
  const wave = Object.fromEntries(waves.map((w) => [w.slug, w.id]));
  const entries = [
    ['masters', '219', 'Sam Racer', 'MIDWEEK CYCLING'],
    ['masters', '250', 'Alex Rider', 'MIDWEEK CYCLING'],
    ['masters', '204', 'Pat Guelph', 'GUELPH CYCLING CLUB'],
    ['cat-b', '441', 'Jo Peterborough', 'PETERBOROUGH CYCLING CLUB'],
    ['cat-b', '468', 'Kim Wildrock', ' WILD ROCK OUTFITTERS '],
    ['cat-b', '21', 'Max Short', ''],
    ['juniors', '219', 'Young Twin', 'MIDWEEK CYCLING'], // same plate, another wave
  ] as const;
  for (const [w, bib, fullName, team] of entries) {
    const [p] = await db
      .insert(raceParticipants)
      .values({ raceId: wave[w]!, bib, fullName, team })
      .returning({ id: raceParticipants.id });
    rider[`${w}/${bib}`] = p!.id;
  }
  const [g] = await db
    .insert(galleries)
    .values({ photographerId: owner, eventId, singlePriceCents: 1500 })
    .returning({ id: galleries.id });
  galleryId = g!.id;
  // The photographer shot the masters and Cat B, not the juniors.
  await db.insert(galleryRaces).values([
    { galleryId, raceId: wave.masters! },
    { galleryId, raceId: wave['cat-b']! },
  ]);
});

afterAll(async () => {
  await testDb?.stop();
});

describe('galleryRoster', () => {
  it("lists the gallery's waves by plate", async () => {
    const roster = await galleryRoster(db, galleryId, eventId);
    expect(roster.map((r) => `${r.raceName} ${r.bib}`)).toEqual([
      'Cat B 21',
      'Masters 204',
      'Masters 219',
      'Masters 250',
      'Cat B 441',
      'Cat B 468',
    ]);
    expect(roster.find((r) => r.bib === '468')!.team).toBe('WILD ROCK OUTFITTERS');
    expect(roster.find((r) => r.bib === '21')!.team).toBeNull();
  });
});

describe('photoTagHints', () => {
  it('suggests riders from plates, jerseys and kit, learning from confirmed photos', async () => {
    // Elsewhere in the gallery: 441 confirmed in a Wild Rock jersey (not his registered
    // club), 204 confirmed by hand on a photo with only him in it.
    const p441 = await photo();
    await tag(p441, 'cat-b/441', await figure(p441, 1, ['WILDROCK', 'SHIMANO']));
    const p204 = await photo();
    await figure(p204, 2);
    await tag(p204, 'cat-b/21', null, 'rejected'); // rejected tags say nothing
    await tag(p204, 'masters/204', null);

    // The photo being tagged: 250 already tagged; three riders nobody has named.
    const target = await photo();
    const named = await figure(target, 5, ['250']);
    await tag(target, 'masters/250', named);
    await figure(target, 9, ['2', 'MIDWEEK']); // a partial plate and a Midweek jersey
    await figure(target, 1, ['WILDROCK']); // the Wild Rock kit again
    await figure(target, 2); // looks like 204

    const hints = await photoTagHints(db, owner, target);
    expect(hints.map((h) => [h.rider.bib, h.reasons])).toEqual([
      ['441', ['WILDROCK jersey, like their other photos', 'looks like them']],
      ['204', ['looks like them']],
      ['219', ['"2" on plate', 'MIDWEEK jersey']],
      // The Wild Rock rider in the results: suggested too, but below the rider seen in it.
      ['468', ['WILD jersey']],
    ]);
    // Four riders the same size, one tagged: the photo needs more tags.
    const [listed] = (await listGalleryPhotos(db, owner, galleryId)).filter((x) => x.id === target);
    expect([listed!.riders, listed!.tags.length]).toEqual([4, 1]);
    // Only the gallery's waves: the junior 219 isn't suggested.
    expect(hints.find((h) => h.rider.bib === '219')!.rider.raceName).toBe('Masters');
  });

  it('has nothing to say about unknown, unowned or fully named photos', async () => {
    expect(await photoTagHints(db, owner, 'not-a-uuid')).toEqual([]);
    const p = await photo();
    expect(await photoTagHints(db, owner, p)).toEqual([]); // nobody detected
    const f = await figure(p, 3, ['MIDWEEK']);
    expect(await photoTagHints(db, stranger, p)).toEqual([]);
    await tag(p, 'masters/219', f);
    expect(await photoTagHints(db, owner, p)).toEqual([]);
  });
});

describe('tagging a rider picked from the list', () => {
  it('tags that rider even when the plate is used in another wave', async () => {
    const p = await photo();
    const junior = await tagPhotoByBib(db, owner, p, '219', rider['juniors/219']);
    expect(junior).toMatchObject({ ok: true, value: { fullName: 'Young Twin' } });
    // Typed without picking: the gallery's own wave wins.
    const typed = await tagPhotoByBib(db, owner, p, '219');
    expect(typed).toMatchObject({ ok: true, value: { fullName: 'Sam Racer' } });
    const [listed] = (await listGalleryPhotos(db, owner, galleryId)).filter((x) => x.id === p);
    expect(listed!.tags.map((t) => t.participantId).sort()).toEqual(
      [rider['juniors/219'], rider['masters/219']].sort(),
    );
  });
});
