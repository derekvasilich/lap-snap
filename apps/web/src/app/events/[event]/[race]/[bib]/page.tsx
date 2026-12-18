import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AddToCart } from '@/components/cart-buttons';
import { PhotoLightbox } from '@/components/photo-lightbox';
import { PhotoTile } from '@/components/photo-tile';
import type { ViewerPhoto } from '@/components/photo-viewer';
import { readCart } from '@/lib/cart';
import { getRiderStory, type StoryLap, type StoryPhoto } from '@/lib/data';
import { getDb } from '@/lib/db';
import {
  formatDuration,
  formatEventDate,
  formatGap,
  formatStartTime,
  ordinal,
  resultLabel,
} from '@/lib/format';
import { mediaUrl } from '@/lib/media';
import { routes } from '@/lib/routes';
import { teamSlug } from '@/lib/teams';
import { unnamedRidersInRace } from '@/lib/unnamed-riders';
import { IsThisYou } from './is-this-you';

type Props = { params: Promise<{ event: string; race: string; bib: string }> };

async function load(params: Props['params']) {
  const { event, race, bib } = await params;
  return getRiderStory(
    getDb(),
    decodeURIComponent(event),
    decodeURIComponent(race),
    decodeURIComponent(bib),
  );
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const story = await load(params);
  if (!story) return { title: 'Race Story' };
  return {
    title: `${story.rider.fullName} — ${story.race.name}, ${story.event.name}`,
    description: `${story.rider.fullName}'s race lap by lap${story.photoCount ? `, with ${story.photoCount} photos` : ''}.`,
  };
}

const MOMENT_LABELS: Record<string, string> = {
  holeshot: '🚀 Led lap 1',
  lead_change: '⚡ Took the lead',
  winning_move: '🏆 Winning move',
  bell_lap: '🔔 Bell lap',
  finish: '🏁 Won the race',
};

function PositionChange({ lap, previous }: { lap: StoryLap; previous: StoryLap | undefined }) {
  if (!previous || lap.position == null || previous.position == null) return null;
  const change = previous.position - lap.position;
  if (change === 0) return <span className="text-zinc-400">=</span>;
  return change > 0 ? (
    <span className="text-emerald-600" title={`Gained ${change}`}>
      ▲{change}
    </span>
  ) : (
    <span className="text-rose-600" title={`Lost ${-change}`}>
      ▼{-change}
    </span>
  );
}

function PhotoGridOf({ photos }: { photos: StoryPhoto[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {photos.map((p) => (
        <PhotoTile
          key={p.id}
          id={p.id}
          thumbKey={p.thumbKey}
          lapNumber={p.lapNumber}
          position={p.positionAtCapture}
          gapToLeaderMs={p.gapToLeaderMs}
          photographerName={p.photographerName}
        />
      ))}
    </div>
  );
}

/** Photos off the laps: before the start, after the finish, or with no usable time. */
function PhotoSection({
  title,
  aside,
  photos,
}: {
  title: string;
  aside?: string | null;
  photos: StoryPhoto[];
}) {
  if (photos.length === 0) return null;
  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-6">
        <h2 className="text-lg font-bold">{title}</h2>
        {aside && <span className="tabular text-sm text-zinc-600">{aside}</span>}
      </div>
      <PhotoGridOf photos={photos} />
    </section>
  );
}

export default async function RiderStoryPage({ params }: Props) {
  const story = await load(params);
  if (!story) notFound();
  const {
    event,
    race,
    rider,
    laps,
    beforeStart,
    afterFinish,
    fromTheRace,
    startAt,
    moments,
    starters,
    leaderLaps,
  } = story;
  const storyPhotos = [
    ...new Map(
      [...beforeStart, ...laps.flatMap((lap) => lap.photos), ...afterFinish, ...fromTheRace].map(
        (p) => [p.id, p],
      ),
    ).values(),
  ];
  const allPhotoIds = storyPhotos.map((p) => p.id);
  const unnamed = await unnamedRidersInRace(getDb(), rider.id);
  const storyPath = routes.rider(event.slug, race.slug, rider.bib);
  const isThisYou = unnamed.riders.length > 0 && (
    <IsThisYou
      participantId={rider.id}
      riders={unnamed.riders.map((r) => ({
        riderId: r.riderId,
        photoHref: routes.photo(r.photoId),
        teamWord: r.teamWord,
      }))}
      total={unnamed.total}
      signInHref={`/login?next=${encodeURIComponent(storyPath)}`}
      hasPhotos={storyPhotos.length > 0}
    />
  );
  const cartIds = await readCart();
  const inCart = new Set(cartIds);
  // The viewer pages through the whole story in the order it's shown.
  const viewerPhotos: ViewerPhoto[] = storyPhotos.map((p) => ({
    id: p.id,
    previewUrl: mediaUrl(p.previewKey),
    riders: [],
    shareHref: routes.share(p.id, { race: race.slug, bib: rider.bib }),
    caption: [
      p.lapNumber != null ? `Lap ${p.lapNumber}` : null,
      p.positionAtCapture != null ? ordinal(p.positionAtCapture) : null,
      p.gapToLeaderMs != null && p.gapToLeaderMs > 0 ? formatGap(p.gapToLeaderMs) : null,
      `📷 ${p.photographerName}`,
    ]
      .filter(Boolean)
      .join(' · '),
  }));
  const momentsByLap = new Map<number, string[]>();
  for (const m of moments) {
    if (m.lapNumber == null) continue;
    const list = momentsByLap.get(m.lapNumber) ?? [];
    list.push(MOMENT_LABELS[m.type] ?? m.type);
    momentsByLap.set(m.lapNumber, list);
  }

  return (
    <PhotoLightbox photos={viewerPhotos} cartIds={cartIds}>
      <div className="space-y-8">
        <header className="rounded-2xl bg-ink p-6 text-white sm:p-8">
          <Link
            href={routes.race(event.slug, race.slug)}
            className="text-sm text-zinc-400 hover:text-white"
          >
            ← {race.name} · {event.name} · {formatEventDate(event.startsOn)}
          </Link>
          <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-2">
            <h1 className="text-3xl font-black sm:text-4xl">{rider.fullName}</h1>
            <span className="tabular rounded-md bg-white px-2 py-0.5 text-lg font-black text-ink">
              #{rider.bib}
            </span>
          </div>
          {teamSlug(rider.team) ? (
            <p className="mt-1">
              <Link
                href={routes.team(event.slug, teamSlug(rider.team))}
                className="text-zinc-300 hover:text-white"
              >
                {rider.team}
              </Link>
            </p>
          ) : (
            rider.team && <p className="mt-1 text-zinc-300">{rider.team}</p>
          )}
          <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat
              label="Result"
              value={resultLabel({ ...rider, leaderLaps })}
              sub={starters ? `of ${starters}` : undefined}
            />
            <Stat label="Time" value={formatDuration(rider.totalTimeMs)} />
            <Stat label="Laps" value={String(rider.lapsCompleted ?? laps.length)} />
            <Stat label="Photos" value={String(story.photoCount)} />
          </dl>
          {allPhotoIds.length > 1 && (
            <div className="mt-6 max-w-xs">
              <AddToCart
                photoIds={allPhotoIds}
                inCart={inCart}
                label={`Add all ${allPhotoIds.length} photos to cart`}
              />
            </div>
          )}
        </header>

        {storyPhotos.length === 0 && isThisYou}

        <PhotoSection
          title="Before the start"
          aside={startAt ? `Start · ${formatStartTime(startAt)}` : null}
          photos={beforeStart}
        />

        {laps.length === 0 ? (
          <p className="text-zinc-500">No lap data published for this race.</p>
        ) : (
          <ol className="space-y-4">
            {laps.map((lap, i) => (
              <li key={lap.lapNumber} className="rounded-xl border border-zinc-200 bg-white p-4">
                <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
                  <h2 className="text-lg font-bold">Lap {lap.lapNumber}</h2>
                  <span className="tabular font-semibold">
                    {ordinal(lap.position)} <PositionChange lap={lap} previous={laps[i - 1]} />
                  </span>
                  <span className="tabular text-sm text-zinc-600">
                    Lap {formatDuration(lap.lapTimeMs)}
                  </span>
                  <span className="tabular text-sm text-zinc-600">
                    {lap.gapToLeaderMs === 0
                      ? 'Leading'
                      : `${formatGap(lap.gapToLeaderMs)} to leader`}
                  </span>
                  {lap.groupNumber != null && lap.groupNumber > 1 && (
                    <span className="text-sm text-zinc-500">Group {lap.groupNumber}</span>
                  )}
                  {(momentsByLap.get(lap.lapNumber) ?? []).map((label) => (
                    <span
                      key={label}
                      className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900"
                    >
                      {label}
                    </span>
                  ))}
                </div>
                {lap.photos.length > 0 ? (
                  <div className="mt-3">
                    <PhotoGridOf photos={lap.photos} />
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-zinc-400">No photos on this lap yet.</p>
                )}
              </li>
            ))}
          </ol>
        )}

        <PhotoSection title="After the finish" photos={afterFinish} />
        <PhotoSection title="Photos from the race" photos={fromTheRace} />
        {storyPhotos.length > 0 && isThisYou}
      </div>
    </PhotoLightbox>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-zinc-400">{label}</dt>
      <dd className="tabular mt-0.5 text-2xl font-bold">
        {value}
        {sub && <span className="ml-1 text-sm font-normal text-zinc-400">{sub}</span>}
      </dd>
    </div>
  );
}
