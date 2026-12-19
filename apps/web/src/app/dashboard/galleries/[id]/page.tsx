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
  missingRiders,
  photoStatusCounts,
  taggingProgress,
  type GalleryPhotoTag,
} from '@/lib/gallery-photos';
import { kitMatchingStatus, type KitMatchingStatus } from '@/lib/kit-matching';
import { KIT_RETENTION_DAYS } from '@/lib/policies';
import { mediaUrl } from '@/lib/media';
import { getGalleryRaceIds, getMyGallery, getProfile, listEventWaves } from '@/lib/photographer';
import { galleryCovers } from '@/lib/public-gallery';
import { routes, TIPS } from '@/lib/routes';
import { needsTag } from '@/lib/tag-hints';
import { galleryRoster } from '@/lib/tag-hints-db';
import { GalleryForm } from '../gallery-forms';
import { ClockPanel, type CameraClockView } from './clock-panel';
import { DeleteGallery } from './delete-gallery';
import { PhotoGrid, type PhotoCardData } from './photo-grid';
import { PublicLink } from './public-link';
import { PublishForm } from './publish-form';
import { ReadingProgress } from './reading-progress';
import { Uploader } from './uploader';

function tagDetail(tag: GalleryPhotoTag): string | null {
  if (tag.lapNumber === null) return null;
  const parts = [`Lap ${tag.lapNumber}`];
  if (tag.positionAtCapture) parts.push(ordinal(tag.positionAtCapture));
  if (tag.gapToLeaderMs) parts.push(formatGap(tag.gapToLeaderMs));
  return parts.join(' · ');
}

/** Photos without a capture time can't be placed on laps or checked against timing. Tells the
 *  photographer what that costs and how to avoid it next time. */
function NoCaptureTimes({ untimed, of }: { untimed: number; of: number }) {
  const all = untimed === of;
  return (
    <section
      role="note"
      aria-label="Photos without capture times"
      className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
    >
      <h2 className="font-bold">
        {all
          ? 'None of these photos have a capture time'
          : `${untimed} of ${of} photos have no capture time`}
      </h2>
      <p className="mt-1">
        A capture time is the moment your camera took the photo, saved inside the file. LapSnap uses
        it to put each photo on the right lap, show the rider’s position and gap, and check every
        plate read against the timing.
      </p>
      <p className="mt-2">
        Without it, {all ? 'these photos' : 'those photos'} aren’t on a lap, and confident plate
        reads were published on the plate alone. Give them a quick look under{' '}
        <span className="font-semibold">Not checked</span>.
      </p>
      <p className="mt-2 font-semibold">For a better result next time</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        <li>Upload the original JPEGs straight from your camera or card.</li>
        <li>
          Copies saved from Facebook, Instagram or messaging apps, and screenshots, have it
          stripped.
        </li>
        <li>
          Exporting from Lightroom or similar? Keep the metadata (in Lightroom: Metadata → All
          Metadata).
        </li>
      </ul>
      <p className="mt-2">
        <Link href={routes.photographerTips(TIPS.captureTimes)} className="underline">
          More tips for better tagging
        </Link>
      </p>
    </section>
  );
}

/** Why look-alike suggestions aren't running, when they aren't. */
function KitMatchingNote({ kit }: { kit: KitMatchingStatus }) {
  if (kit.on) return null;
  const why = kit.expired
    ? `its data was deleted ${KIT_RETENTION_DAYS} days after you published`
    : kit.youthRaces.length
      ? `this gallery includes youth waves (${kit.youthRaces.join(', ')}). LapSnap never matches minors by what they wear; plate reading still works`
      : 'they’re turned off in Settings';
  return (
    <p className="text-sm text-zinc-600">
      <span className="font-semibold">Look-alike suggestions are off:</span> {why}.
      {kit.youthRaces.length > 0 && !kit.expired && (
        <>
          {' '}
          <Link href={routes.photographerTips(TIPS.youth)} className="underline">
            How to keep them for adult waves
          </Link>
        </>
      )}
    </p>
  );
}

export const metadata: Metadata = { title: 'Gallery' };

export default async function GalleryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser(`/dashboard/galleries/${id}`);
  const data = await getMyGallery(getDb(), user.id, id);
  if (!data) notFound();
  const { gallery, event } = data;
  const db = getDb();
  const [
    photos,
    counts,
    cameraClocks,
    waves,
    raceIds,
    covers,
    profile,
    roster,
    missing,
    progress,
    kit,
  ] = await Promise.all([
    listGalleryPhotos(db, user.id, id),
    photoStatusCounts(db, user.id, id),
    listCameraClocks(db, user.id, id),
    listEventWaves(db, gallery.eventId),
    getGalleryRaceIds(db, gallery.id),
    galleryCovers(db, [gallery.id]),
    getProfile(db, user.id),
    galleryRoster(db, gallery.id, gallery.eventId),
    missingRiders(db, user.id, gallery.id),
    taggingProgress(db, user.id, gallery.id),
    kitMatchingStatus(db, gallery.id),
  ]);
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
      plateRiderId: t.plate ? t.detectedRiderId : null,
    })),
  }));
  const unchecked = photos.reduce((n, p) => n + p.tags.filter((t) => t.state === 'auto').length, 0);
  const needTag = cards.filter((c) => c.needsTag).length;
  const missingByWave = new Map<string, typeof missing>();
  for (const r of missing)
    missingByWave.set(r.raceName, [...(missingByWave.get(r.raceName) ?? []), r]);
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

        {progress.read < progress.photos && (
          <ReadingProgress read={progress.read} of={progress.photos} />
        )}
        <KitMatchingNote kit={kit} />
        {progress.untimed > 0 && <NoCaptureTimes untimed={progress.untimed} of={progress.photos} />}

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
        <PublishForm
          galleryId={gallery.id}
          published={gallery.state === 'published'}
          checklist={{ unchecked, needTag, missing: missing.length, processing: pending }}
        />
        {gallery.state === 'published' && profile && (
          <PublicLink path={routes.gallery(profile.slug, gallery.slug)} />
        )}
        {missing.length > 0 && (
          <details className="rounded-xl border border-zinc-200 bg-white p-4">
            <summary className="cursor-pointer font-bold">
              Riders with no photos ({missing.length})
            </summary>
            <p className="mt-2 text-sm text-zinc-600">
              Riders in your waves you haven’t tagged anywhere. Missed them, or they’re in an
              untagged photo: try <span className="font-semibold">No suggestions</span>.
            </p>
            {[...missingByWave].map(([wave, riders]) => (
              <div key={wave} className="mt-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                  {wave} · {riders.length}
                </h3>
                <ul className="mt-1 columns-2 gap-4 text-sm">
                  {riders.map((r) => (
                    <li key={r.participantId} className="truncate">
                      <span className="tabular font-semibold">#{r.bib}</span> {r.fullName}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </details>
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
            kitMatching: gallery.kitMatching,
          }}
        />
        <div className="border-t border-zinc-200 pt-4">
          <DeleteGallery galleryId={gallery.id} name={gallery.title ?? event.name} photos={total} />
        </div>
      </aside>
    </div>
  );
}
