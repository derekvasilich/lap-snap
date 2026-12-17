import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink } from '@/components/external-link';
import { getDb } from '@/lib/db';
import { disciplineLabel, formatEventDate } from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { getPublicProfile } from '@/lib/photographer';
import { routes } from '@/lib/routes';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await getPublicProfile(getDb(), decodeURIComponent((await params).slug));
  return { title: data ? `${data.profile.displayName} — race photographer` : 'Photographer' };
}

export default async function PhotographerPage({ params }: Props) {
  const data = await getPublicProfile(getDb(), decodeURIComponent((await params).slug));
  if (!data) notFound();
  const { profile, galleries } = data;

  return (
    <div className="space-y-8">
      <header className="rounded-2xl bg-ink p-6 text-white sm:p-8">
        <div className="text-sm uppercase tracking-wide text-zinc-400">Race photographer</div>
        <h1 className="mt-1 text-3xl font-black sm:text-4xl">{profile.displayName}</h1>
        {(profile.homeRegion || profile.disciplines.length > 0) && (
          <p className="mt-2 text-zinc-300">
            {[profile.homeRegion, profile.disciplines.map(disciplineLabel).join(', ')]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
        {profile.bio && (
          <p className="mt-4 max-w-2xl whitespace-pre-line text-zinc-200">{profile.bio}</p>
        )}
        <div className="mt-4 flex gap-4 text-sm">
          {profile.instagramUrl && (
            <ExternalLink
              href={profile.instagramUrl}
              nofollow
              className="underline hover:text-brand"
            >
              Instagram
            </ExternalLink>
          )}
          {profile.websiteUrl && (
            <ExternalLink href={profile.websiteUrl} nofollow className="underline hover:text-brand">
              Website
            </ExternalLink>
          )}
        </div>
      </header>

      <section>
        <h2 className="mb-3 text-xl font-bold">Galleries</h2>
        {galleries.length === 0 ? (
          <p className="text-zinc-500">No published galleries yet.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {galleries.map((g) => {
              const cover = mediaUrl(g.cover?.thumbKey);
              return (
                <Link
                  key={g.eventSlug}
                  href={routes.gallery(profile.slug, g.eventSlug)}
                  className="group block overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm hover:border-brand"
                >
                  <div className="aspect-[3/2] overflow-hidden bg-zinc-200">
                    {cover && (
                      <img
                        src={cover}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover transition group-hover:scale-105"
                      />
                    )}
                  </div>
                  <div className="p-4">
                    <div className="text-xs font-semibold uppercase tracking-wide text-brand">
                      {disciplineLabel(g.discipline)}
                    </div>
                    <div className="mt-1 font-bold">{g.title ?? g.eventName}</div>
                    <div className="mt-1 text-sm text-zinc-500">
                      {g.title && `${g.eventName} · `}
                      {formatEventDate(g.startsOn)}
                    </div>
                    <div className="mt-3 text-sm font-medium">{g.photoCount} photos</div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
