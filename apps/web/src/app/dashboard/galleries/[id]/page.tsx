import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import {
  describeClockOffset,
  formatCaptureTime,
  formatGap,
  formatEventDate,
  GALLERY_STATE_LABELS,
  ordinal,
} from '@/lib/format';
import {
  listCameraClocks,
  listGalleryPhotos,
  photoStatusCounts,
  type GalleryPhotoTag,
} from '@/lib/gallery-photos';
import { mediaUrl } from '@/lib/media';
import { getGalleryRaceIds, getMyGallery, getProfile, listEventWaves } from '@/lib/photographer';
import { galleryCovers } from '@/lib/public-gallery';
import { routes } from '@/lib/routes';
import { needsTag } from '@/lib/tag-hints';
import { galleryRoster } from '@/lib/tag-hints-db';
import { GalleryForm } from '../gallery-forms';
import { ClockPanel, type CameraClockView } from './clock-panel';
import { PhotoGrid, type PhotoCardData } from './photo-grid';
import { PublicLink } from './public-link';
import { PublishForm } from './publish-form';
import { Uploader } from './uploader';

function tagDetail(tag: GalleryPhotoTag): string | null {
  if (tag.lapNumber === null) return null;
  const parts = [`Lap ${tag.lapNumber}`];
  if (tag.positionAtCapture) parts.push(ordinal(tag.positionAtCapture));
  if (tag.gapToLeaderMs) parts.push(formatGap(tag.gapToLeaderMs));
  return parts.join(' · ');
}

export const metadata: Metadata = { title: 'Gallery' };

export default async function GalleryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser(`/dashboard/galleries/${id}`);
  const data = await getMyGallery(getDb(), user.id, id);
  if (!data) notFound();
  const { gallery, event } = data;
  const db = getDb();
  const [photos, counts, cameraClocks, waves, raceIds, covers, profile, roster] = await Promise.all(
    [
      listGalleryPhotos(db, user.id, id),
      photoStatusCounts(db, user.id, id),
      listCameraClocks(db, user.id, id),
      listEventWaves(db, gallery.eventId),
      getGalleryRaceIds(db, gallery.id),
      galleryCovers(db, [gallery.id]),
      getProfile(db, user.id),
      galleryRoster(db, gallery.id, gallery.eventId),
    ],
  );
  const coverPhotoId = covers.get(gallery.id)?.photoId ?? null;
  const clocks: CameraClockView[] = cameraClocks.map((c) => ({
    camera: c.camera,
    photos: c.photos,
    summary: describeClockOffset(c.offsetMs),
    detail: c.manual
      ? 'set by you'
      : c.offsetMs === null
        ? null
        : `from ${c.matches} plate reads, ±${((c.residualMs ?? 0) / 1000).toFixed(1)} s`,
    manual: c.manual,
  }));
  const cards: PhotoCardData[] = photos.map((p) => ({
    id: p.id,
    status: p.status,
    thumbUrl: p.status === 'ready' || p.status === 'hidden' ? mediaUrl(p.thumbKey) : null,
    filename: p.originalFilename,
    capturedAt: formatCaptureTime(p.capturedAtCorrected),
    needsTag: needsTag(p),
    tags: p.tags.map((t) => ({
      id: t.id,
      participantId: t.participantId,
      label: `#${t.bib} ${t.fullName}`,
      detail: tagDetail(t),
      source: t.source,
      state: t.state,
    })),
  }));
  const total = Object.values(counts).reduce((a, b) => a + b, 0) - (counts.deleted ?? 0);
  const pending = (counts.uploaded ?? 0) + (counts.processing ?? 0);
  const untagged = photos.filter((p) => p.tags.length === 0).length;
  const toReview = photos.reduce(
    (n, p) => n + p.tags.filter((t) => t.state === 'possible').length,
    0,
  );

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_360px]">
      <div className="space-y-6">
        <div>
          <Link href="/dashboard" className="text-sm text-zinc-500 hover:text-brand">
            ← Dashboard
          </Link>
          <h1 className="mt-1 text-3xl font-black">{gallery.title ?? event.name}</h1>
          <p className="mt-1 text-zinc-600">
            <Link href={routes.event(event.slug)} className="hover:text-brand">
              {event.name}
            </Link>{' '}
            · {formatEventDate(event.startsOn)}
          </p>
        </div>

        <Uploader galleryId={gallery.id} />

        {cards.length > 0 ? (
          <section aria-label="Photos" className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-xl font-bold">Photos</h2>
              <p className="text-sm text-zinc-500">
                {toReview > 0 && (
                  <span className="mr-3 font-semibold text-amber-700">
                    {toReview} tag{toReview === 1 ? '' : 's'} to review (✓ to confirm)
                  </span>
                )}
                {untagged > 0
                  ? `${untagged} untagged: type the plate number to tag a rider`
                  : 'Every photo is tagged'}
              </p>
            </div>
            <PhotoGrid
              photos={cards}
              roster={roster}
              cover={{
                galleryId: gallery.id,
                photoId: coverPhotoId,
                chosen: coverPhotoId !== null && coverPhotoId === gallery.coverPhotoId,
              }}
            />
          </section>
        ) : (
          <p className="text-sm text-zinc-500">No photos yet.</p>
        )}
      </div>

      <aside className="space-y-4">
        <dl className="grid grid-cols-2 gap-4 rounded-xl border border-zinc-200 bg-white p-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-zinc-500">Status</dt>
            <dd className="font-semibold">
              {GALLERY_STATE_LABELS[gallery.state] ?? gallery.state}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-zinc-500">Photos</dt>
            <dd className="tabular font-semibold">{total}</dd>
          </div>
          {pending > 0 && (
            <p className="col-span-2 text-sm text-zinc-600">{pending} still processing</p>
          )}
        </dl>
        <PublishForm galleryId={gallery.id} published={gallery.state === 'published'} />
        {gallery.state === 'published' && profile && (
          <PublicLink path={routes.gallery(profile.slug, event.slug)} />
        )}
        <ClockPanel galleryId={gallery.id} clocks={clocks} />
        <h2 className="font-bold">Settings</h2>
        <GalleryForm
          galleryId={gallery.id}
          accreditation={{
            required: event.mediaAccreditationRequired,
            url: event.mediaAccreditationUrl,
          }}
          waves={waves}
          defaults={{
            raceIds,
            title: gallery.title,
            singlePriceCents: gallery.singlePriceCents,
            wholeRaceBundlePriceCents: gallery.wholeRaceBundlePriceCents,
            packages: gallery.packages,
            hubVisibility: gallery.hubVisibility,
            crossPhotographerBundles: gallery.crossPhotographerBundles,
            accreditationConfirmed: gallery.accreditationConfirmed,
          }}
        />
      </aside>
    </div>
  );
}
