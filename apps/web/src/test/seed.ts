/**
 * Demo data for local development and integration tests: real (anonymized) results from the
 * importer fixtures, plus a demo photographer whose placeholder photos are tagged to riders at
 * each lap. No image files: the UI shows a placeholder when a photo has no preview yet.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { parseCrossMgr, parseRaceResultBundle, parseZone4 } from '@lapsnap/core';
import {
  events,
  galleries,
  passings,
  photographerProfiles,
  photos,
  photoTags,
  raceParticipants,
  races,
  users,
  type AnyDatabase,
} from '@lapsnap/db';
import { persistResults, sha256 } from '@lapsnap/ingest';
import { PHOTOGRAPHER_TERMS_VERSION } from '../lib/policies';

const fixture = (name: string) =>
  readFileSync(new URL(`../../../../packages/core/fixtures/${name}`, import.meta.url), 'utf8');

export const DEMO = {
  zone4EventSlug: '2025-hardwood-cross-o-cup-p-b-trek',
  zone4RaceName: 'Category A Men (17+)',
  photographerSlug: 'demo-photographer',
  /** Fraction of a lap between the timing line and where the demo photographer stands. */
  spotLag: 0.4,
};

export async function seedDemo(db: AnyDatabase) {
  const imports = [
    {
      results: parseZone4(
        fixture('zone4-hardwood-cx-2025.html'),
        'https://zone4.ca/race/2025-10-05/31a1c7c6/results',
      ),
    },
    {
      results: parseCrossMgr(fixture('crossmgr-thrill-on-the-hill-2026-r3.html'), {
        sourceUrl: 'https://www.results.crossmgr.com/2026/NEOcx/Thrill-on-the-Hill-r3.html',
        timeZone: 'America/New_York',
      }),
      overrides: { discipline: 'cx' as const },
    },
    {
      results: parseRaceResultBundle(
        JSON.stringify({
          eventId: '431200',
          config: JSON.parse(fixture('raceresult-christie-cross-config.json')),
          list: JSON.parse(fixture('raceresult-christie-cross-laps.json')),
          // From the racetiming.ca homepage directory, as a live import archives it.
          date: '2026-10-25',
        }),
        'https://racetiming.ca/rr4eventpage.php?EventId=2640',
      ),
      overrides: { discipline: 'cx' as const },
    },
  ];
  for (const { results, overrides } of imports) {
    const hash = sha256(JSON.stringify(results));
    await persistResults(db, {
      results,
      rawPayloadKey: `raw/demo/${hash}`,
      contentHash: hash,
      overrides,
    });
  }

  const [user] = await db
    .insert(users)
    .values({
      cognitoSub: 'demo-photographer',
      email: 'demo-photographer@example.com',
      displayName: 'Demo Photographer',
    })
    .onConflictDoUpdate({ target: users.cognitoSub, set: { displayName: 'Demo Photographer' } })
    .returning({ id: users.id });
  await db
    .insert(photographerProfiles)
    .values({
      userId: user!.id,
      slug: DEMO.photographerSlug,
      displayName: 'Demo Photographer',
      bio: 'Placeholder photographer for local development.',
      homeRegion: 'ON',
      disciplines: ['cx', 'xc_mtb'],
      defaultSinglePriceCents: 1200,
      termsVersion: PHOTOGRAPHER_TERMS_VERSION,
      termsAcceptedAt: new Date(),
    })
    .onConflictDoNothing();

  const [event] = await db.select().from(events).where(eq(events.slug, DEMO.zone4EventSlug));
  const [gallery] = await db
    .insert(galleries)
    .values({
      photographerId: user!.id,
      eventId: event!.id,
      slug: event!.slug,
      title: 'Hardwood CX — the run-up',
      state: 'published',
      singlePriceCents: 1200,
      wholeRaceBundlePriceCents: 3500,
      publishedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [galleries.photographerId, galleries.slug],
      set: { state: 'published' },
    })
    .returning({ id: galleries.id });

  const eventRaces = await db
    .select({ id: races.id, name: races.name })
    .from(races)
    .where(
      and(
        eq(races.eventId, event!.id),
        inArray(races.name, [DEMO.zone4RaceName, 'Category B Women (17+)']),
      ),
    );

  let photoCount = 0;
  for (const race of eventRaces) {
    const rows = await db
      .select({
        participantId: raceParticipants.id,
        bib: raceParticipants.bib,
        lapNumber: passings.lapNumber,
        passingAt: passings.passingAt,
        lapTimeMs: passings.lapTimeMs,
        position: passings.positionAtPassing,
        gapToLeaderMs: passings.gapToLeaderMs,
        groupNumber: passings.groupNumber,
      })
      .from(passings)
      .innerJoin(raceParticipants, eq(raceParticipants.id, passings.participantId))
      .where(eq(raceParticipants.raceId, race.id))
      .orderBy(asc(passings.passingAt));
    for (const row of rows) {
      if (!row.passingAt || !row.lapTimeMs) continue;
      // Photographed partway round the lap, before crossing the line at `passingAt`.
      const capturedAt = new Date(
        row.passingAt.getTime() - Math.round((1 - DEMO.spotLag) * row.lapTimeMs),
      );
      const digest = createHash('sha256')
        .update(`${row.participantId}:${row.lapNumber}`)
        .digest('hex');
      const [photo] = await db
        .insert(photos)
        .values({
          galleryId: gallery!.id,
          originalKey: `demo/originals/${digest}.jpg`,
          originalFilename: `DSC_${digest.slice(0, 4).toUpperCase()}.jpg`,
          sha256: digest,
          width: 6000,
          height: 4000,
          capturedAtCorrected: capturedAt,
          status: 'ready',
        })
        .onConflictDoNothing()
        .returning({ id: photos.id });
      if (!photo) continue;
      await db.insert(photoTags).values({
        photoId: photo.id,
        participantId: row.participantId,
        source: 'ocr',
        confidence: 0.99,
        state: 'auto',
        raceId: race.id,
        lapNumber: row.lapNumber,
        positionAtCapture: row.position,
        gapToLeaderMs: row.gapToLeaderMs,
        groupNumber: row.groupNumber,
      });
      photoCount += 1;
    }
  }
  return { galleryId: gallery!.id, photographerId: user!.id, photoCount };
}
