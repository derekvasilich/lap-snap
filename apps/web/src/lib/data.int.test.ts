import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  galleries,
  photoTags,
  photos,
  raceParticipants,
  races,
  riderOptouts,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { DEMO, seedDemo } from '../test/seed';
import {
  eventYears,
  featuredShareCard,
  getEvent,
  getEventTeam,
  getPhoto,
  getRaceResults,
  getRiderStory,
  getShareCard,
  listEvents,
  searchRiders,
} from './data';

let testDb: TestDatabase;
let db: AnyDatabase;
let seeded: Awaited<ReturnType<typeof seedDemo>>;
let catASlug: string;

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  seeded = await seedDemo(db);
  const event = await getEvent(db, DEMO.zone4EventSlug);
  catASlug = event!.races.find((r) => r.name === DEMO.zone4RaceName)!.slug;
});

afterAll(async () => {
  await testDb?.stop();
});

describe('events', () => {
  it('finds a featured share card from public photos', async () => {
    const [photo] = await db.select({ id: photos.id }).from(photos).limit(1);
    await db.update(photos).set({ previewKey: 'demo/preview.jpg' }).where(eq(photos.id, photo!.id));

    expect(await featuredShareCard(db)).toMatchObject({
      race: expect.any(String),
      bib: expect.any(String),
    });
  });

  it('lists events newest first with published photo counts', async () => {
    const list = await listEvents(db);
    expect(list.map((e) => e.slug)).toEqual([
      'christie-cross-2026', // Oct 25, 2026
      'thrill-on-the-hill-2026', // Oct 4, 2026
      DEMO.zone4EventSlug, // Oct 5, 2025
    ]);
    expect(list[2]!.photoCount).toBe(seeded.photoCount);
    expect(list[1]!.photoCount).toBe(0);
  });

  it('finds events by fuzzy name or location', async () => {
    expect((await listEvents(db, { query: 'hardwod' }))[0]!.slug).toBe(DEMO.zone4EventSlug);
    expect((await listEvents(db, { query: 'Akron' }))[0]!.slug).toBe('thrill-on-the-hill-2026');
    expect(await listEvents(db, { query: '100%_' })).toEqual([]);
  });

  it('filters by region, photos, discipline and year', async () => {
    const slugs = async (filters: Parameters<typeof listEvents>[1]) =>
      (await listEvents(db, filters)).map((e) => e.slug);
    const ontario = { country: 'CA' as const, code: 'ON' };
    // Zone4 says Ontario; CrossMgr's "Akron, OH, USA" is placed in Ohio; Christie Cross unknown.
    expect(await slugs({ region: ontario })).toEqual([DEMO.zone4EventSlug]);
    expect(await slugs({ region: { country: 'US', code: 'OH' } })).toEqual([
      'thrill-on-the-hill-2026',
    ]);
    expect(await slugs({ notRegion: ontario })).toEqual([
      'christie-cross-2026',
      'thrill-on-the-hill-2026',
    ]);
    expect(await slugs({ withPhotos: true })).toEqual([DEMO.zone4EventSlug]);
    expect(await slugs({ notRegion: ontario, withPhotos: true })).toEqual([]);
    expect(await slugs({ discipline: 'cx', year: 2025 })).toEqual([DEMO.zone4EventSlug]);
    expect(await slugs({ year: 2024 })).toEqual([]);
    expect(await slugs({ discipline: 'not-a-discipline' })).toHaveLength(3);
    expect(await eventYears(db)).toEqual([2026, 2025]);
  });

  it('returns an event with its races and photographers', async () => {
    const event = await getEvent(db, DEMO.zone4EventSlug);
    expect(event!.races).toHaveLength(15);
    const catA = event!.races.find((r) => r.name === DEMO.zone4RaceName)!;
    expect(catA.photoCount).toBeGreaterThan(0);
    expect(catA.riderCount).toBeGreaterThan(0);
    expect(event!.photographers).toEqual([
      expect.objectContaining({
        photographerSlug: DEMO.photographerSlug,
        photographerName: 'Demo Photographer',
        photoCount: 92,
      }),
    ]);
    expect(await getEvent(db, 'nope')).toBeNull();
  });
});

describe('race results', () => {
  it('orders finishers by place with photo counts, non-finishers after', async () => {
    const results = await getRaceResults(db, DEMO.zone4EventSlug, catASlug);
    const riders = results!.riders;
    expect(riders[0]).toMatchObject({ bib: '33', finalPlace: 1, lapsCompleted: 6 });
    expect(riders[0]!.photoCount).toBe(6);
    expect(results!.leaderLaps).toBe(6);
    const firstNonFinisher = riders.findIndex((r) => r.finalPlace === null);
    if (firstNonFinisher >= 0) {
      expect(riders.slice(firstNonFinisher).every((r) => r.finalPlace === null)).toBe(true);
    }
    expect(await getRaceResults(db, DEMO.zone4EventSlug, 'nope')).toBeNull();
  });
});

describe('team results', () => {
  it("gathers a team's riders from every race, whatever the spelling", async () => {
    const event = await getEvent(db, DEMO.zone4EventSlug);
    const [catA, other] = [
      event!.races.find((r) => r.slug === catASlug)!,
      event!.races.find((r) => r.slug !== catASlug && r.riderCount > 0)!,
    ];
    const raceId = async (slug: string) =>
      (await db.select({ id: races.id }).from(races).where(eq(races.slug, slug)))[0]!.id;
    const [otherRider] = await db
      .select({ id: raceParticipants.id })
      .from(raceParticipants)
      .where(eq(raceParticipants.raceId, await raceId(other.slug)))
      .limit(1);
    await db
      .update(raceParticipants)
      .set({ team: "Bateman's Bike Co" })
      .where(
        and(eq(raceParticipants.raceId, await raceId(catA.slug)), eq(raceParticipants.bib, '33')),
      );
    await db
      .update(raceParticipants)
      .set({ team: 'BATEMANS BIKE CO' })
      .where(eq(raceParticipants.id, otherRider!.id));

    const team = await getEventTeam(db, DEMO.zone4EventSlug, 'batemans-bike-co');
    expect(team!.team.riders).toBe(2);
    expect(team!.races.map((r) => r.slug).sort()).toEqual([catA.slug, other.slug].sort());
    const a = team!.races.find((r) => r.slug === catA.slug)!;
    expect(a.leaderLaps).toBe(6);
    expect(a.riders).toEqual([
      expect.objectContaining({ bib: '33', finalPlace: 1, photoCount: 6 }),
    ]);

    expect(await getEventTeam(db, DEMO.zone4EventSlug, 'nobody')).toBeNull();
    expect(await getEventTeam(db, 'no-such-event', 'batemans-bike-co')).toBeNull();
  });
});

describe('rider race story', () => {
  it('gives every lap with position, gap and the photos from that lap', async () => {
    const story = await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '33');
    expect(story!.rider.fullName).toBeTruthy();
    expect(story!.laps).toHaveLength(6);
    expect(story!.laps[5]).toMatchObject({ lapNumber: 6, position: 1, elapsedMs: 3_203_495 });
    expect(story!.laps.every((l) => l.photos.length === 1)).toBe(true);
    expect(story!.laps[0]!.photos[0]).toMatchObject({
      lapNumber: 1,
      photographerSlug: DEMO.photographerSlug,
      priceCents: 1200,
    });
    expect(story!.photoCount).toBe(6);
    expect(story!.beforeStart).toEqual([]);
    expect(story!.afterFinish).toEqual([]);
    expect(story!.fromTheRace).toEqual([]);
    expect(story!.startAt).toBeInstanceOf(Date);
    expect(story!.moments.map((m) => m.type)).toContain('finish');
    expect(story!.starters).toBeGreaterThan(1);
    expect(story!.leaderLaps).toBe(6);
    expect(await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '99999')).toBeNull();
    expect(await getRiderStory(db, 'nope', catASlug, '33')).toBeNull();
  });
});

describe('share cards', () => {
  it("gives a tagged rider's result in a public photo, and nothing for anyone else", async () => {
    const story = await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '33');
    const photo = story!.laps[2]!.photos[0]!;
    const card = await getShareCard(db, photo.id, catASlug, '33');
    expect(card).toMatchObject({
      bib: '33',
      lapNumber: 3,
      positionAtCapture: story!.laps[2]!.position,
      status: 'finished',
      finalPlace: 1,
      photographerName: photo.photographerName,
    });
    expect(card).toHaveProperty('previewKey');
    expect(card).toHaveProperty('bbox');
    expect(await getShareCard(db, photo.id, catASlug, '9999')).toBeNull();
    expect(await getShareCard(db, photo.id, 'nope', '33')).toBeNull();
    expect(await getShareCard(db, 'not-a-uuid', catASlug, '33')).toBeNull();
  });
});

describe('search', () => {
  it('finds riders by plate number', async () => {
    const hits = await searchRiders(db, '33');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.bib === '33')).toBe(true);
    const hardwood = hits.find(
      (h) => h.eventSlug === DEMO.zone4EventSlug && h.raceSlug === catASlug,
    );
    expect(hardwood!.photoCount).toBe(6);
  });

  it('finds riders by name despite typos, optionally within one event', async () => {
    const story = await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '33');
    const name = story!.rider.fullName;
    const typo = name.slice(0, -1);
    const hits = await searchRiders(db, typo, { eventSlug: DEMO.zone4EventSlug });
    expect(hits[0]!.fullName).toBe(name);
    expect(await searchRiders(db, '  ')).toEqual([]);
    expect(await searchRiders(db, '33', { since: '2100-01-01' })).toEqual([]);
    const placed = await searchRiders(db, '33', { region: { country: 'US', code: 'OH' } });
    expect(placed[0]!.photoCount).toBeGreaterThan(0);
  });
});

describe('visibility', () => {
  it('shows a published photo with its riders and race context', async () => {
    const story = await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '33');
    const photo = await getPhoto(db, story!.laps[2]!.photos[0]!.id);
    expect(photo).toMatchObject({ eventSlug: DEMO.zone4EventSlug, priceCents: 1200 });
    expect(photo!.riders).toEqual([
      expect.objectContaining({ bib: '33', lapNumber: 3, raceSlug: catASlug }),
    ]);
    expect(await getPhoto(db, 'not-a-uuid')).toBeNull();
    expect(await getPhoto(db, '00000000-0000-0000-0000-000000000000')).toBeNull();
  });

  it('hides riders with a verified opt-out everywhere', async () => {
    const [race] = await db.select().from(races).where(eq(races.slug, catASlug));
    const [rider] = await db
      .select()
      .from(raceParticipants)
      .where(and(eq(raceParticipants.raceId, race!.id), eq(raceParticipants.bib, '33')));
    const before = await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '33');
    const photoId = before!.laps[0]!.photos[0]!.id;

    await db.insert(riderOptouts).values({
      participantId: rider!.id,
      fullName: rider!.fullName,
      email: 'rider@example.com',
      verifiedAt: new Date(),
    });
    const after = await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '33');
    expect(after!.photoCount).toBe(0);
    expect((await getRaceResults(db, DEMO.zone4EventSlug, catASlug))!.riders[0]!.photoCount).toBe(
      0,
    );
    expect((await getPhoto(db, photoId))!.riders).toEqual([]);
    await db.delete(riderOptouts).where(eq(riderOptouts.participantId, rider!.id));
  });

  it('hides photos from unpublished galleries and rejected tags', async () => {
    await db.update(photoTags).set({ state: 'rejected' }).where(eq(photoTags.positionAtCapture, 1));
    const results = await getRaceResults(db, DEMO.zone4EventSlug, catASlug);
    expect(results!.riders[0]!.photoCount).toBeLessThan(6);
    await db.update(photoTags).set({ state: 'auto' }).where(eq(photoTags.state, 'rejected'));

    await db.update(galleries).set({ state: 'draft' }).where(eq(galleries.id, seeded.galleryId));
    expect((await listEvents(db))[1]!.photoCount).toBe(0);
    expect((await getRiderStory(db, DEMO.zone4EventSlug, catASlug, '33'))!.photoCount).toBe(0);
    await db
      .update(galleries)
      .set({ state: 'published' })
      .where(eq(galleries.id, seeded.galleryId));
  });
});
