import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { cosineDistance, desc, eq, sql } from 'drizzle-orm';
import { createDb, type Database } from './client';
import { runMigrations } from './migrate';
import {
  detectedRiders,
  events,
  feeSchedules,
  galleries,
  orders,
  photographerBalanceLedger,
  photos,
  raceParticipants,
  races,
  REID_EMBEDDING_DIMENSIONS,
  users,
} from './schema';

/** Await a promise that must reject, and return the underlying Postgres error. */
async function pgError(
  promise: PromiseLike<unknown>,
): Promise<{ message: string; constraint?: string }> {
  try {
    await promise;
  } catch (err) {
    return ((err as { cause?: unknown }).cause ?? err) as { message: string; constraint?: string };
  }
  throw new Error('Expected the query to fail');
}

let container: StartedPostgreSqlContainer;
let db: Database;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').start();
  await runMigrations(container.getConnectionUri());
  db = createDb(container.getConnectionUri());
});

afterAll(async () => {
  await db?.$client.end();
  await container?.stop();
});

const event = (name: string, externalEventId: string, locationName = 'Ontario') => ({
  slug: externalEventId,
  name,
  startsOn: '2026-06-20',
  locationName,
  discipline: 'xc_mtb' as const,
  sourcePlatform: 'zone4' as const,
  externalEventId,
});

describe('migrations', () => {
  it('are idempotent', async () => {
    await expect(runMigrations(container.getConnectionUri())).resolves.toBeUndefined();
  });
});

describe('events', () => {
  it('finds events by fuzzy name despite typos (pg_trgm)', async () => {
    await db
      .insert(events)
      .values([
        event('MTB O-Cup #3 Hardwood Ski & Bike', 'hardwood-2026', 'Oro Station'),
        event('MTB O-Cup #1 Highlands Nordic', 'highlands-2026', 'Duntroon'),
        event('Kingston Cyclocross Weekend', 'kingston-cx-2026', 'Kingston'),
      ]);
    const query = 'hardwod ocup';
    const [best] = await db
      .select({ name: events.name })
      .from(events)
      .orderBy(desc(sql`word_similarity(${query}, ${events.name})`))
      .limit(1);
    expect(best?.name).toBe('MTB O-Cup #3 Hardwood Ski & Bike');
  });

  it('upserts on (source_platform, external_event_id) so re-syncs are idempotent', async () => {
    const upsert = (name: string) =>
      db
        .insert(events)
        .values(event(name, 'upsert-test'))
        .onConflictDoUpdate({
          target: [events.sourcePlatform, events.externalEventId],
          set: { name },
        });
    await upsert('Original name');
    await upsert('Updated name');
    const rows = await db.select().from(events).where(eq(events.externalEventId, 'upsert-test'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe('Updated name');
  });
});

describe('race participants', () => {
  it('enforces one bib per race', async () => {
    const [ev] = await db.insert(events).values(event('Bib test', 'bib-test')).returning();
    const [race] = await db
      .insert(races)
      .values({ eventId: ev!.id, slug: 'elite-men', name: 'Elite Men' })
      .returning();
    await db
      .insert(raceParticipants)
      .values({ raceId: race!.id, bib: '101', fullName: 'Alex Rider' });
    const err = await pgError(
      db.insert(raceParticipants).values({ raceId: race!.id, bib: '101', fullName: 'Sam Racer' }),
    );
    expect(err.constraint).toBe('race_participants_race_bib_uq');
  });
});

describe('re-identification embeddings (pgvector)', () => {
  it('returns the nearest rider crop by cosine distance', async () => {
    const [user] = await db
      .insert(users)
      .values({ cognitoSub: 'sub-photog', email: 'photog@example.com' })
      .returning();
    const [ev] = await db
      .insert(events)
      .values(event('Embedding test', 'embedding-test'))
      .returning();
    const [gallery] = await db
      .insert(galleries)
      .values({ photographerId: user!.id, eventId: ev!.id, singlePriceCents: 1000 })
      .returning();
    const [photo] = await db
      .insert(photos)
      .values({ galleryId: gallery!.id, originalKey: 'raw/1.jpg', sha256: 'abc' })
      .returning();

    const basis = (i: number) =>
      Array.from({ length: REID_EMBEDDING_DIMENSIONS }, (_, j) => (j === i ? 1 : 0));
    await db.insert(detectedRiders).values([
      {
        photoId: photo!.id,
        bbox: { x: 0, y: 0, w: 1, h: 1 },
        embedding: basis(0),
        clusterId: 'red-kit',
      },
      {
        photoId: photo!.id,
        bbox: { x: 0, y: 0, w: 1, h: 1 },
        embedding: basis(1),
        clusterId: 'blue-kit',
      },
    ]);

    const query = basis(1).map((v, j) => (j === 0 ? 0.1 : v));
    const [nearest] = await db
      .select({ clusterId: detectedRiders.clusterId })
      .from(detectedRiders)
      .orderBy(cosineDistance(detectedRiders.embedding, query))
      .limit(1);
    expect(nearest?.clusterId).toBe('blue-kit');
  });
});

describe('photographer balance ledger', () => {
  it('is append-only', async () => {
    const [user] = await db
      .insert(users)
      .values({ cognitoSub: 'sub-ledger', email: 'ledger@example.com' })
      .returning();
    const [schedule] = await db
      .insert(feeSchedules)
      .values({ version: 1, pctBps: 800, fixedCents: 99, effectiveFrom: '2027-01-01' })
      .returning();
    const [order] = await db
      .insert(orders)
      .values({
        buyerEmail: 'racer@example.com',
        paymentProvider: 'stripe',
        currency: 'CAD',
        subtotalCents: 1000,
        serviceFeeCents: 179,
        taxCents: 153,
        totalCents: 1332,
        feeScheduleId: schedule!.id,
      })
      .returning();
    const [entry] = await db
      .insert(photographerBalanceLedger)
      .values({
        photographerId: user!.id,
        entryType: 'sale_credit',
        amountCents: 1000,
        currency: 'CAD',
        orderId: order!.id,
      })
      .returning();

    const updateErr = await pgError(
      db
        .update(photographerBalanceLedger)
        .set({ amountCents: 999_999 })
        .where(eq(photographerBalanceLedger.id, entry!.id)),
    );
    expect(updateErr.message).toMatch(/append-only \(UPDATE not allowed\)/);
    const deleteErr = await pgError(
      db.delete(photographerBalanceLedger).where(eq(photographerBalanceLedger.id, entry!.id)),
    );
    expect(deleteErr.message).toMatch(/append-only \(DELETE not allowed\)/);
  });
});
