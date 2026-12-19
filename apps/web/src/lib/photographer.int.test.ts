import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  events,
  galleries,
  photographerProfiles,
  userRoles,
  users,
  type AnyDatabase,
} from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { DEMO, seedDemo } from '../test/seed';
import {
  createCustomEvent,
  createGallery,
  getGalleryRaceIds,
  getMyGallery,
  getProfile,
  getPublicProfile,
  listEventWaves,
  listMyGalleries,
  saveProfile,
  termsCurrent,
  updateGallery,
  upsertUser,
} from './photographer';
import { PHOTOGRAPHER_TERMS_VERSION } from './policies';
import { gallerySchema, profileSchema } from './schemas';

let testDb: TestDatabase;
let db: AnyDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
  await seedDemo(db);
});

afterAll(async () => {
  await testDb?.stop();
});

const profile = (slug: string, name = 'Sam Shutter') =>
  profileSchema.parse({
    displayName: name,
    slug,
    disciplines: ['cx'],
    defaultSinglePrice: '12',
    acceptTerms: 'on',
  });
const gallery = (price = '15', extra: Record<string, unknown> = {}) =>
  gallerySchema.parse({ singlePrice: price, hubVisibility: 'on', ...extra });

describe('users', () => {
  it('creates a user on first sign-in and refreshes the email later', async () => {
    const id = await upsertUser(db, { sub: 'cognito-1', email: 'sam@example.com', name: 'Sam' });
    const again = await upsertUser(db, {
      sub: 'cognito-1',
      email: 'sam2@example.com',
      name: 'Sam',
    });
    expect(again).toBe(id);
    const [user] = await db.select().from(users).where(eq(users.id, id));
    expect(user).toMatchObject({ email: 'sam2@example.com', displayName: 'Sam' });
  });
});

describe('profiles', () => {
  it('saves a profile, grants the photographer role, and enforces unique addresses', async () => {
    const sam = await upsertUser(db, { sub: 'cognito-sam', email: 'sam3@example.com', name: null });
    const alex = await upsertUser(db, {
      sub: 'cognito-alex',
      email: 'alex@example.com',
      name: null,
    });
    expect(await getProfile(db, sam)).toBeNull();

    await expect(saveProfile(db, sam, profile('sam-shutter'))).resolves.toEqual({
      ok: true,
      value: undefined,
    });
    expect(await getProfile(db, sam)).toMatchObject({
      slug: 'sam-shutter',
      defaultSinglePriceCents: 1200,
    });
    const roles = await db.select().from(userRoles).where(eq(userRoles.userId, sam));
    expect(roles.map((r) => r.role)).toEqual(['photographer']);

    // Editing your own profile keeps your address.
    await expect(saveProfile(db, sam, profile('sam-shutter', 'Sam S.'))).resolves.toMatchObject({
      ok: true,
    });
    await expect(saveProfile(db, alex, profile('sam-shutter'))).resolves.toEqual({
      ok: false,
      field: 'slug',
      message: 'That address is taken',
    });
  });

  it('records which photographer terms they agreed to, and asks again when they change', async () => {
    const kim = await upsertUser(db, { sub: 'cognito-kim', email: 'kim@example.com', name: null });
    const unticked = { ...profile('kim-shoots'), acceptTerms: false };
    await expect(saveProfile(db, kim, unticked)).resolves.toEqual({
      ok: false,
      field: 'acceptTerms',
      message: 'Agree to the photographer terms to continue',
    });
    expect(await getProfile(db, kim)).toBeNull();

    await saveProfile(db, kim, profile('kim-shoots'));
    const agreed = await getProfile(db, kim);
    expect(agreed!.termsVersion).toBe(PHOTOGRAPHER_TERMS_VERSION);
    expect(termsCurrent(agreed)).toBe(true);
    const when = agreed!.termsAcceptedAt;
    // Later saves don't need the box, and keep the date they agreed.
    await expect(saveProfile(db, kim, unticked)).resolves.toMatchObject({ ok: true });
    expect((await getProfile(db, kim))!.termsAcceptedAt).toEqual(when);

    // The terms change: they have to agree again.
    await db
      .update(photographerProfiles)
      .set({ termsVersion: '2020-01-01' })
      .where(eq(photographerProfiles.userId, kim));
    expect(termsCurrent(await getProfile(db, kim))).toBe(false);
    expect(termsCurrent(null)).toBe(false);
    await expect(saveProfile(db, kim, unticked)).resolves.toMatchObject({ ok: false });
    await saveProfile(db, kim, profile('kim-shoots'));
    expect(termsCurrent(await getProfile(db, kim))).toBe(true);
  });
});

describe('galleries', () => {
  let owner: string;
  let stranger: string;
  let galleryId: string;

  beforeAll(async () => {
    owner = await upsertUser(db, { sub: 'g-owner', email: 'owner@example.com', name: null });
    stranger = await upsertUser(db, {
      sub: 'g-stranger',
      email: 'stranger@example.com',
      name: null,
    });
    await saveProfile(db, owner, profile('gallery-owner'));
  });

  const slugOf = async (id: string) => (await getMyGallery(db, owner, id))!.gallery.slug;
  let youthId: string;

  it('creates several galleries per event, each with its own address', async () => {
    const first = await createGallery(db, owner, DEMO.zone4EventSlug, gallery());
    expect(first.ok).toBe(true);
    galleryId = (first as { value: string }).value;
    // Untitled: the event's address. Titled: the title's.
    expect(await slugOf(galleryId)).toBe(DEMO.zone4EventSlug);
    const youth = await createGallery(
      db,
      owner,
      DEMO.zone4EventSlug,
      gallery('10', { title: 'Youth waves' }),
    );
    youthId = (youth as { value: string }).value;
    expect(youthId).not.toBe(galleryId);
    expect(await slugOf(youthId)).toBe('youth-waves');
    const third = await createGallery(db, owner, DEMO.zone4EventSlug, gallery('20'));
    expect(await slugOf((third as { value: string }).value)).toBe(`${DEMO.zone4EventSlug}-2`);
    await expect(createGallery(db, owner, 'no-such-event', gallery())).resolves.toMatchObject({
      ok: false,
      message: 'Event not found',
    });
  });

  it('moves the address with the title until the gallery is first published', async () => {
    await updateGallery(db, owner, youthId, gallery('10', { title: 'Kids races' }));
    expect(await slugOf(youthId)).toBe('kids-races');
    // Saving other settings (same title) keeps it; so does renaming to its own address.
    await updateGallery(db, owner, galleryId, gallery('15'));
    expect(await slugOf(galleryId)).toBe(DEMO.zone4EventSlug);
    await db.update(galleries).set({ publishedAt: new Date() }).where(eq(galleries.id, youthId));
    await updateGallery(db, owner, youthId, gallery('10', { title: 'U15 and U17' }));
    expect(await slugOf(youthId)).toBe('kids-races'); // links are out there now
    expect((await getMyGallery(db, owner, youthId))!.gallery.title).toBe('U15 and U17');
  });

  it('lists only my galleries, with event details', async () => {
    const mine = await listMyGalleries(db, owner);
    expect(mine).toHaveLength(3);
    expect(mine[0]).toEqual(
      expect.objectContaining({
        id: galleryId,
        state: 'draft',
        eventSlug: DEMO.zone4EventSlug,
        photoCount: 0,
      }),
    );
    expect(await listMyGalleries(db, stranger)).toEqual([]);
  });

  it("never shows or edits someone else's gallery", async () => {
    expect((await getMyGallery(db, owner, galleryId))!.gallery.singlePriceCents).toBe(1500);
    expect(await getMyGallery(db, stranger, galleryId)).toBeNull();
    expect(await getMyGallery(db, owner, 'not-a-uuid')).toBeNull();
    await expect(updateGallery(db, stranger, galleryId, gallery('1'))).resolves.toMatchObject({
      ok: false,
    });
    await expect(updateGallery(db, owner, galleryId, gallery('18'))).resolves.toEqual({
      ok: true,
      value: undefined,
    });
    expect((await getMyGallery(db, owner, galleryId))!.gallery.singlePriceCents).toBe(1800);
  });

  it('saves package deals and clears them when the rows are emptied', async () => {
    const deals = { packageCount: ['5', '10'], packagePrice: ['35', '60'] };
    await updateGallery(db, owner, galleryId, gallery('9', deals));
    expect((await getMyGallery(db, owner, galleryId))!.gallery.packages).toEqual([
      { photoCount: 5, priceCents: 3500 },
      { photoCount: 10, priceCents: 6000 },
    ]);
    await updateGallery(db, owner, galleryId, gallery('18'));
    expect((await getMyGallery(db, owner, galleryId))!.gallery.packages).toEqual([]);
  });

  it('requires the accreditation confirmation where the event asks for it', async () => {
    const slug = await createCustomEvent(db, owner, {
      name: 'O-Cup Test Round',
      startsOn: '2027-05-15',
      locationName: 'Duntroon',
      region: { country: 'CA' as const, code: 'ON' },
      discipline: 'xc_mtb',
    });
    await db.update(events).set({ mediaAccreditationRequired: true }).where(eq(events.slug, slug));
    await expect(createGallery(db, owner, slug, gallery())).resolves.toMatchObject({
      ok: false,
      field: 'accreditationConfirmed',
    });
    const created = await createGallery(
      db,
      owner,
      slug,
      gallery('15', { accreditationConfirmed: 'on' }),
    );
    expect(created.ok).toBe(true);
    const id = (created as { value: string }).value;
    await expect(updateGallery(db, owner, id, gallery('15'))).resolves.toMatchObject({
      ok: false,
      field: 'accreditationConfirmed',
    });
  });
});

describe('custom events and public profiles', () => {
  it('creates events with unique, dated slugs', async () => {
    const user = await upsertUser(db, {
      sub: 'events-user',
      email: 'events@example.com',
      name: null,
    });
    const input = {
      name: 'Tuesday Night Crit',
      startsOn: '2027-06-01',
      locationName: null,
      region: { country: 'US' as const, code: 'VT' },
      discipline: 'crit' as const,
    };
    expect(await createCustomEvent(db, user, input)).toBe('tuesday-night-crit-2027');
    expect(await createCustomEvent(db, user, input)).toBe('tuesday-night-crit-2027-2');
    expect(await createCustomEvent(db, user, { ...input, name: '2027 Spring Classic' })).toBe(
      '2027-spring-classic',
    );
    const [event] = await db
      .select()
      .from(events)
      .where(eq(events.slug, 'tuesday-night-crit-2027'));
    expect(event).toMatchObject({
      sourcePlatform: 'custom',
      createdBy: user,
      country: 'US',
      region: 'VT',
      timeZone: 'America/New_York',
    });
  });

  it('shows only published galleries on the public profile', async () => {
    const result = await getPublicProfile(db, DEMO.photographerSlug);
    expect(result!.profile.displayName).toBe('Demo Photographer');
    expect(result!.galleries).toEqual([
      expect.objectContaining({ eventSlug: DEMO.zone4EventSlug, photoCount: 92 }),
    ]);
    await db
      .update(galleries)
      .set({ state: 'draft' })
      .where(eq(galleries.photographerId, result!.profile.userId));
    expect((await getPublicProfile(db, DEMO.photographerSlug))!.galleries).toEqual([]);
    await db
      .update(galleries)
      .set({ state: 'published' })
      .where(eq(galleries.photographerId, result!.profile.userId));
    expect(await getPublicProfile(db, 'nobody-here')).toBeNull();
  });
});

describe('which waves a gallery covers', () => {
  it('lists the waves with their categories, and stores only a partial choice', async () => {
    const [christie] = await db
      .select({ id: events.id })
      .from(events)
      .where(eq(events.slug, 'christie-cross-2026'));
    const waves = await listEventWaves(db, christie!.id);
    expect(waves.map((w) => w.label)).toEqual(['Wave 1', 'Wave 2', 'Wave 3', 'Wave 4', 'Wave 5']);
    const wave3 = waves[2]!;
    expect(wave3.detail).toBe('Cat B, Gender Diverse, Master Men 35+');
    expect(wave3.raceIds).toHaveLength(3);

    const shooter = await upsertUser(db, {
      sub: 'cognito-waves',
      email: 'w@example.com',
      name: null,
    });
    const input = (ticked: string[][]) =>
      gallerySchema.parse({
        singlePrice: '12',
        waves: ticked.map((ids) => ids.join(',')),
        wavesShown: '1',
      });
    const created = await createGallery(
      db,
      shooter,
      'christie-cross-2026',
      input([waves[0]!.raceIds, wave3.raceIds]),
    );
    const id = (created as { value: string }).value;
    expect((await getGalleryRaceIds(db, id)).sort()).toEqual(
      [...waves[0]!.raceIds, ...wave3.raceIds].sort(),
    );

    // Every wave ticked is stored as "the whole event" (no rows).
    await updateGallery(db, shooter, id, input(waves.map((w) => w.raceIds)));
    expect(await getGalleryRaceIds(db, id)).toEqual([]);

    // Only Wave 3; race ids from another event are ignored.
    const foreign = '00000000-0000-4000-8000-000000000000';
    await updateGallery(db, shooter, id, input([wave3.raceIds, [foreign]]));
    expect((await getGalleryRaceIds(db, id)).sort()).toEqual([...wave3.raceIds].sort());

    // A form that didn't show the choice leaves it alone.
    await updateGallery(db, shooter, id, gallery('14'));
    expect(await getGalleryRaceIds(db, id)).toHaveLength(3);
  });
});
