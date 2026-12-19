import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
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
import {
  confirmTags,
  listGalleryPhotos,
  missingRiders,
  rejectSuggestion,
  setRiderSkipped,
  tagPhotoByBib,
} from './gallery-photos';
import { upsertUser } from './photographer';
import { figureHints, galleryRoster } from './tag-hints-db';
import {
  checkClaim,
  claimRider,
  MAX_OPEN_CLAIMS,
  publicRiderCrop,
  unnamedRidersInRace,
} from './unnamed-riders';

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

async function figure(photoId: string, direction: number, chest: string[] = [], x = 0.1) {
  const ocr: OcrCandidate[] = chest.map((text) => ({ text, confidence: 0.9, region: 'chest' }));
  const [row] = await db
    .insert(detectedRiders)
    .values({
      photoId,
      bbox: { x, y: 0.1, w: 0.3, h: 0.7 },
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
  state: 'confirmed' | 'rejected' | 'possible' = 'confirmed',
) {
  const [row] = await db
    .insert(photoTags)
    .values({
      photoId,
      participantId: rider[key]!,
      detectedRiderId,
      source: state === 'possible' ? 'reid' : 'manual',
      confidence: state === 'possible' ? 0.6 : 1,
      state,
    })
    .returning({ id: photoTags.id });
  return row!.id;
}

/** The strip for one photo, as "bib: reasons" per candidate, per figure. */
async function strip(photoId: string, user = owner) {
  const figures = (await figureHints(db, user, { photoId })).get(photoId) ?? [];
  return figures.map((f) => ({
    riderId: f.riderId,
    candidates: f.candidates.map((c) => ({
      bib: c.rider.bib,
      reasons: c.reasons,
      tagId: c.tagId,
      sameTeamAs: c.sameTeamAs,
      refs: c.refs.length,
    })),
  }));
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
    .values({ photographerId: owner, eventId, slug: 'hints', singlePriceCents: 1500 })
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

describe('figureHints', () => {
  let target: string;
  let refs441: string;

  it('asks about each unnamed rider, with candidates and crops of them to compare', async () => {
    // Elsewhere in the gallery: 441 confirmed in a Wild Rock jersey (not his registered
    // club), 204 confirmed by hand on a photo with only him in it.
    const p441 = await photo();
    refs441 = await figure(p441, 1, ['WILDROCK', 'SHIMANO']);
    await tag(p441, 'cat-b/441', refs441);
    const p204 = await photo();
    await figure(p204, 2);
    await tag(p204, 'cat-b/21', null, 'rejected'); // rejected tags say nothing
    await tag(p204, 'masters/204', null);

    // The photo being tagged: 250 already tagged; three riders nobody has named.
    target = await photo();
    const named = await figure(target, 5, ['250'], 0);
    await tag(target, 'masters/250', named);
    await figure(target, 9, ['2', 'MIDWEEK'], 0.2); // a partial plate and a Midweek jersey
    await figure(target, 1, ['WILDROCK'], 0.4); // the Wild Rock kit again
    await figure(target, 2, [], 0.6); // looks like 204

    const figures = await strip(target);
    // Left to right; the named rider isn't asked about.
    expect(figures.map((f) => f.candidates.map((c) => c.bib))).toEqual([
      ['219'],
      ['441', '468'],
      ['204'],
    ]);
    expect(figures[0]!.candidates[0]).toMatchObject({
      reasons: ['"2" on plate', 'MIDWEEK jersey'],
      tagId: null,
      refs: 0, // no confirmed photos of 219 yet
    });
    expect(figures[1]!.candidates).toMatchObject([
      { reasons: ['WILDROCK jersey, like their other photos', 'looks like them'], refs: 1 },
      { reasons: ['WILD jersey'], refs: 0 },
    ]);
    // 204's crop comes from the photo with only him in it.
    expect(figures[2]!.candidates[0]).toMatchObject({ reasons: ['looks like them'], refs: 1 });
    const all = await figureHints(db, owner, { galleryId });
    expect(all.get(target)!.map((f) => f.riderId)).toEqual(figures.map((f) => f.riderId));
    // Photos where everyone is identified have nothing to ask.
    expect(all.has(p441)).toBe(false);
    expect(all.has(p204)).toBe(false);
    // Four riders the same size, one tagged: the photo needs more tags.
    const [listed] = (await listGalleryPhotos(db, owner, galleryId)).filter((x) => x.id === target);
    expect([listed!.riders, listed!.tags.length]).toEqual([4, 1]);
  });

  it('tags the rider picked in the strip on that box, and remembers "not them"', async () => {
    const [mid, wild] = (await strip(target)).map((f) => f.riderId);
    await tagPhotoByBib(db, owner, target, '441', rider['cat-b/441'], wild);
    let figures = await strip(target);
    expect(figures.map((f) => f.riderId)).not.toContain(wild);
    // 219 ruled out for the Midweek rider: not suggested here again. The strip still asks
    // who they are, with no guesses.
    await rejectSuggestion(db, owner, target, rider['masters/219']!);
    figures = await strip(target);
    expect(figures.find((f) => f.riderId === mid)!.candidates).toEqual([]);
    // The box picked for 441 is a crop to compare from now on.
    const p = await photo();
    await figure(p, 1, ['WILDROCK']);
    expect((await strip(p))[0]!.candidates[0]).toMatchObject({ bib: '441', refs: 2 });
  });

  it("shows the tagger's unsure tag first, and flags teammates", async () => {
    const p = await photo();
    const f = await figure(p, 7, ['MIDWEEK']);
    const tagId = await tag(p, 'masters/250', f, 'possible');
    const [only] = await strip(p);
    expect(only!.candidates).toMatchObject([
      { bib: '250', reasons: ['matched by kit'], tagId, sameTeamAs: '219' },
      { bib: '219', reasons: ['MIDWEEK jersey'], tagId: null, sameTeamAs: '250' },
    ]);
    // Picking someone else for that box rejects the tagger's guess.
    await tagPhotoByBib(db, owner, p, '219', rider['masters/219'], f);
    expect(await strip(p)).toEqual([]);
    const [listed] = (await listGalleryPhotos(db, owner, galleryId)).filter((x) => x.id === p);
    expect(listed!.tags.map((t) => t.bib)).toEqual(['219']);
  });

  it('has nothing to say about unknown, unowned or fully named photos', async () => {
    expect((await figureHints(db, owner, { photoId: 'not-a-uuid' })).size).toBe(0);
    const p = await photo();
    expect(await strip(p)).toEqual([]); // nobody detected
    const f = await figure(p, 3, ['MIDWEEK']);
    expect(await strip(p, stranger)).toEqual([]);
    expect((await figureHints(db, stranger, { galleryId })).size).toBe(0);
    await tag(p, 'masters/219', f);
    expect(await strip(p)).toEqual([]);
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

describe('spot-checking and who is missing', () => {
  it('confirms unchecked tags in bulk, only the owner’s and only ones still waiting', async () => {
    const p = await photo();
    const f = await figure(p, 4, ['204']);
    const [auto] = await db
      .insert(photoTags)
      .values({
        photoId: p,
        participantId: rider['masters/204']!,
        detectedRiderId: f,
        source: 'ocr',
        confidence: 0.97,
        state: 'auto',
      })
      .returning({ id: photoTags.id });
    expect(await confirmTags(db, stranger, [auto!.id])).toEqual([]);
    expect(await confirmTags(db, owner, [auto!.id, 'nope'])).toEqual([galleryId]);
    const [listed] = (await listGalleryPhotos(db, owner, galleryId)).filter((x) => x.id === p);
    expect(listed!.tags).toMatchObject([
      { state: 'confirmed', detectedRiderId: f, plate: false, bib: '204' },
    ]);
    // Already confirmed: nothing to do.
    expect(await confirmTags(db, owner, [auto!.id])).toEqual([]);
  });

  it("lists riders in the gallery's waves with no photos, leaving out non-starters", async () => {
    await db
      .update(raceParticipants)
      .set({ status: 'dns' })
      .where(eq(raceParticipants.id, rider['cat-b/468']!));
    const missing = await missingRiders(db, owner, galleryId);
    // Tagged somewhere by now: 219, 250, 204, 441 (and the junior isn't in the gallery's waves).
    expect(missing.map((r) => `${r.raceName} ${r.bib}`)).toEqual(['Cat B 21']);
    expect(await missingRiders(db, stranger, galleryId)).toEqual([]);
  });
});

describe('"Is this you?"', () => {
  let unnamed: string;
  let shot: string;

  beforeAll(async () => {
    shot = await photo();
    await db
      .update(photos)
      .set({ status: 'ready', previewKey: 'p/shot.jpg' })
      .where(eq(photos.id, shot));
    unnamed = await figure(shot, 11, ['PETERBOROUGH']);
  });

  it('shows nothing until the gallery is published', async () => {
    expect((await unnamedRidersInRace(db, rider['cat-b/21']!)).total).toBe(0);
    expect(await publicRiderCrop(db, unnamed)).toBeNull();
    await db
      .update(galleries)
      .set({ state: 'published', publishedAt: new Date() })
      .where(eq(galleries.id, galleryId));
    expect(await publicRiderCrop(db, unnamed)).toMatchObject({ previewKey: 'p/shot.jpg' });
  });

  it("lists unnamed riders in the race's photos, the rider's team kit first", async () => {
    const other = await photo();
    await db.update(photos).set({ status: 'ready' }).where(eq(photos.id, other));
    const bigger = await db
      .insert(detectedRiders)
      .values({ photoId: other, bbox: { x: 0, y: 0, w: 0.5, h: 0.9 }, embedding: kit(12) })
      .returning({ id: detectedRiders.id });
    // A few more riders nobody has named, in another photo, to shuffle.
    const crowd = await photo();
    await db.update(photos).set({ status: 'ready' }).where(eq(photos.id, crowd));
    for (const x of [0, 0.25, 0.5, 0.75]) await figure(crowd, 20, [], x);
    const forJo = await unnamedRidersInRace(db, rider['cat-b/441']!);
    // Jo is tagged in other photos, but not these; the Peterborough jersey comes first, the
    // rest shuffled afresh on each visit.
    expect(forJo.riders[0]).toEqual({ riderId: unnamed, photoId: shot, teamWord: 'PETERBOROUGH' });
    expect(forJo.riders).toContainEqual({ riderId: bigger[0]!.id, photoId: other, teamWord: null });
    const visit = async (seed: number) =>
      (await unnamedRidersInRace(db, rider['cat-b/441']!, 500, () => seed)).riders;
    expect(await visit(0.25)).toEqual(await visit(0.25)); // same shuffle, same order
    expect((await visit(0.25))[0]).toEqual((await visit(0.75))[0]); // team kit stays first
    const others = async (seed: number) => (await visit(seed)).slice(1).map((r) => r.riderId);
    const orders = new Set(
      await Promise.all([0.1, 0.2, 0.3, 0.4, 0.5].map(async (n) => (await others(n)).join())),
    );
    expect(orders.size).toBeGreaterThan(1); // different visits, different orders
    expect([...orders].map((o) => o.split(',').sort().join()).every((o, _, a) => o === a[0])).toBe(
      true,
    ); // the same riders, though
    // Only ready photos in published galleries: the unprocessed test photos aren't offered.
    expect(forJo.riders.every((r) => [shot, other, crowd].includes(r.photoId))).toBe(true);
  });

  it('sends a claim confirmed by email to the photographer as a suggestion', async () => {
    const jo = rider['cat-b/441']!;
    // Before the email goes out: who they say they are, for the email.
    expect(await checkClaim(db, 'Jo@Example.com ', unnamed, jo)).toMatchObject({
      ok: true,
      rider: { fullName: 'Jo Peterborough', eventName: 'Hints CX' },
    });
    expect(await claimRider(db, 'twin@example.com', unnamed, rider['juniors/219']!)).toMatchObject({
      ok: true,
    }); // any email, any rider in the event
    await db.delete(photoTags).where(eq(photoTags.photoId, shot));
    expect(await claimRider(db, ' Jo@Example.com', unnamed, jo)).toEqual({ ok: true });
    const [saved] = await db
      .select({ email: photoTags.claimantEmail, by: photoTags.createdBy })
      .from(photoTags)
      .where(eq(photoTags.photoId, shot));
    expect(saved).toEqual({ email: 'jo@example.com', by: null }); // no account behind it
    // Opening the confirmation link again is fine; it doesn't add a second claim.
    expect(await claimRider(db, 'jo@example.com', unnamed, jo)).toEqual({ ok: true });
    // Gone from the list; a second claim on the same rider is refused.
    expect((await unnamedRidersInRace(db, jo)).riders.map((r) => r.riderId)).not.toContain(unnamed);
    expect(await claimRider(db, 'other@example.com', unnamed, rider['cat-b/21']!)).toMatchObject({
      ok: false,
    });
    // The photographer sees it in the strip, first, with the reason.
    const [f] = (await figureHints(db, owner, { photoId: shot })).get(shot) ?? [];
    expect(f!.candidates[0]).toMatchObject({
      rider: { bib: '441' },
      reasons: ['the rider says it’s them'],
    });
    expect(f!.candidates[0]!.tagId).toBeTruthy();
    // Not trusted until confirmed: the claimed box isn't a crop to compare with yet.
    const p = await photo();
    await figure(p, 11, ['PETERBOROUGH']);
    const elsewhere = (await figureHints(db, owner, { photoId: p })).get(p) ?? [];
    const jos = elsewhere.flatMap((x) => x.candidates).find((c) => c.rider.bib === '441');
    expect(jos?.refs ?? []).not.toContain(unnamed);
  });

  it('caps the claims one email can have waiting in an event', async () => {
    const pics = await Promise.all(
      Array.from({ length: MAX_OPEN_CLAIMS + 1 }, async () => {
        const p = await photo();
        await db.update(photos).set({ status: 'ready' }).where(eq(photos.id, p));
        return figure(p, 13);
      }),
    );
    const results = [];
    for (const f of pics)
      results.push(await claimRider(db, 'c@example.com', f, rider['cat-b/21']!));
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_OPEN_CLAIMS);
    expect(results.at(-1)).toMatchObject({ ok: false });
  });
});

describe('riders who are not racing here, and tags without a box', () => {
  it('counts a tag for the box whose plate reads its number (older tags had no box)', async () => {
    const p = await photo();
    const subject = await figure(p, 14, ['estro'], 0.2);
    const tagged = await figure(p, 15, ['20g', '204', 'GCC'], 0.6);
    await tag(p, 'masters/204', null);
    const figures = await strip(p);
    // Only the untagged subject is asked about, with no guesses.
    expect(figures).toEqual([{ riderId: subject, candidates: [] }]);
    expect(figures.map((f) => f.riderId)).not.toContain(tagged);
  });

  it('skips a spectator: not asked about, not counted, not offered; and undoes it', async () => {
    const p = await photo();
    await db.update(photos).set({ status: 'ready' }).where(eq(photos.id, p));
    const spectator = await figure(p, 16, ['MIDWEEK']);
    const guess = await tag(p, 'masters/250', spectator, 'possible');
    const count = async () =>
      (await listGalleryPhotos(db, owner, galleryId)).find((x) => x.id === p)!.riders;
    expect(await count()).toBe(1);
    expect(await setRiderSkipped(db, stranger, spectator, true)).toBeNull();
    expect(await setRiderSkipped(db, owner, spectator, true)).toBe(galleryId);
    expect(await strip(p)).toEqual([]);
    expect(await count()).toBe(0);
    const [rejected] = await db.select().from(photoTags).where(eq(photoTags.id, guess));
    expect(rejected!.state).toBe('rejected'); // the tagger's guess on them was wrong
    const offered = await unnamedRidersInRace(db, rider['cat-b/21']!, 500);
    expect(offered.riders.map((r) => r.riderId)).not.toContain(spectator);
    await setRiderSkipped(db, owner, spectator, false);
    expect(await count()).toBe(1);
    expect((await strip(p)).map((f) => f.riderId)).toEqual([spectator]);
  });

  it('never takes the spectator left over for a racer the tagger missed', async () => {
    // The racer (typed in by hand) wasn't detected; two people behind the tape were.
    const p = await photo();
    const left = await figure(p, 17, [], 0);
    const right = await figure(p, 18, [], 0.5);
    await tag(p, 'cat-b/21', null);
    await setRiderSkipped(db, owner, left, true);
    // One rider left and one tag: the photo counts as done ...
    expect(await strip(p)).toEqual([]);
    // ... but the spectator left over isn't taken to be 21: not a crop of 21 elsewhere.
    const q = await photo();
    await figure(q, 18);
    const offered = ((await figureHints(db, owner, { photoId: q })).get(q) ?? []).flatMap(
      (f) => f.candidates,
    );
    expect(offered.find((c) => c.rider.bib === '21')?.refs ?? []).not.toContain(right);
  });

  it('takes a typed plate as the one prominent rider, with others small behind them', async () => {
    const [cat] = await db
      .select({ raceId: raceParticipants.raceId })
      .from(raceParticipants)
      .where(eq(raceParticipants.id, rider['cat-b/441']!));
    const [newcomer] = await db
      .insert(raceParticipants)
      .values({ raceId: cat!.raceId, bib: '99', fullName: 'Nia Newcomer', team: '' })
      .returning({ id: raceParticipants.id });
    rider['cat-b/99'] = newcomer!.id;
    // Typed in by hand on a photo with them up close and someone small in the background.
    const p = await photo();
    await figure(p, 19, [], 0.1);
    await db
      .insert(detectedRiders)
      .values({ photoId: p, bbox: { x: 0.8, y: 0.3, w: 0.05, h: 0.1 }, embedding: kit(20) });
    await tag(p, 'cat-b/99', null);
    // In the next photo, the same kit is them.
    const q = await photo();
    await figure(q, 19);
    const [only] = await strip(q);
    expect(only!.candidates[0]).toMatchObject({ bib: '99', reasons: ['looks like them'], refs: 1 });
  });
});
