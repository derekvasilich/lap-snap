import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { formatEventDate, GALLERY_STATE_LABELS } from '@/lib/format';
import { getMyGallery } from '@/lib/photographer';
import { routes } from '@/lib/routes';
import { GalleryForm } from '../gallery-forms';

export const metadata: Metadata = { title: 'Gallery' };

export default async function GalleryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser(`/dashboard/galleries/${id}`);
  const data = await getMyGallery(getDb(), user.id, id);
  if (!data) notFound();
  const { gallery, event, photoCount } = data;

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

        <div className="rounded-xl border-2 border-dashed border-zinc-300 bg-white p-10 text-center">
          <p className="text-lg font-semibold">Upload photos</p>
          <p className="mt-1 text-sm text-zinc-600">
            Coming next: drag in your full-resolution JPEGs straight from the card. LapSnap reads
            plate numbers and capture times and places each photo on the right lap.
          </p>
        </div>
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
            <dd className="tabular font-semibold">{photoCount}</dd>
          </div>
        </dl>
        <h2 className="font-bold">Settings</h2>
        <GalleryForm
          galleryId={gallery.id}
          accreditation={{
            required: event.mediaAccreditationRequired,
            url: event.mediaAccreditationUrl,
          }}
          defaults={{
            title: gallery.title,
            singlePriceCents: gallery.singlePriceCents,
            wholeRaceBundlePriceCents: gallery.wholeRaceBundlePriceCents,
            hubVisibility: gallery.hubVisibility,
            crossPhotographerBundles: gallery.crossPhotographerBundles,
            accreditationConfirmed: gallery.accreditationConfirmed,
          }}
        />
      </aside>
    </div>
  );
}
