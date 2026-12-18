'use client';

import {
  useActionState,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type TransitionStartFunction,
} from 'react';
import {
  clearCoverAction,
  confirmTagAction,
  deletePhotoAction,
  removeTagAction,
  setCoverAction,
  tagPhotoAction,
  type TagState,
} from './photo-actions';

export interface PhotoCardTag {
  id: string;
  label: string;
  detail: string | null;
  source: string;
  /** auto: public, machine-tagged · possible: needs review · confirmed: by the photographer */
  state: string;
}

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Tagged by you',
  ocr: 'Plate read',
  burst: 'Same burst as a plate read',
  reid: 'Matched by kit',
  timing: 'Matched by timing',
  racer_confirmed: 'Confirmed by the racer',
};

export interface PhotoCardData {
  id: string;
  status: string;
  thumbUrl: string | null;
  filename: string | null;
  capturedAt: string;
  tags: PhotoCardTag[];
}

const STATUS_LABELS: Record<string, string> = {
  uploaded: 'Waiting to process',
  processing: 'Processing…',
  hidden: 'Hidden',
};

/** Full-size original, owner only (the route checks and redirects to a signed URL). */
const originalUrl = (photoId: string) => `/api/photos/${photoId}/original`;

function TagForm({ photoId }: { photoId: string }) {
  const [state, action, pending] = useActionState<TagState, FormData>(tagPhotoAction, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="photoId" value={photoId} />
      <div className="flex gap-1">
        <input
          name="bib"
          inputMode="numeric"
          autoComplete="off"
          placeholder="Plate #"
          aria-label="Plate number"
          className="w-full min-w-0 rounded-md border border-zinc-300 px-2 py-1 text-sm placeholder:text-zinc-400"
        />
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-ink px-2 py-1 text-xs font-semibold text-white disabled:opacity-60"
        >
          Tag
        </button>
      </div>
      {state.error && (
        <p className="text-xs text-rose-600" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

function TagList({
  tags,
  startTransition,
}: {
  tags: PhotoCardTag[];
  startTransition: TransitionStartFunction;
}) {
  if (tags.length === 0) return null;
  return (
    <ul className="space-y-1">
      {tags.map((tag) => (
        <li
          key={tag.id}
          data-state={tag.state}
          className={`flex w-full items-center gap-1 rounded-lg py-1 pl-2 pr-1 text-xs ${
            tag.state === 'possible'
              ? 'border border-dashed border-amber-500 bg-amber-50'
              : 'bg-zinc-100'
          }`}
          title={`${SOURCE_LABELS[tag.source] ?? tag.source}${
            tag.state === 'possible' ? ' · not public until you confirm' : ''
          }`}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">
              {tag.state === 'possible' && '? '}
              {tag.label}
            </span>
            {tag.detail && <span className="block text-zinc-500">{tag.detail}</span>}
            {tag.source === 'reid' && tag.state === 'possible' && (
              <span className="block text-amber-800">Matched by kit</span>
            )}
          </span>
          {tag.state !== 'confirmed' && (
            <button
              type="button"
              aria-label={`Confirm ${tag.label}`}
              onClick={() => startTransition(() => confirmTagAction(tag.id))}
              className="px-1 text-zinc-400 hover:text-emerald-600"
            >
              ✓
            </button>
          )}
          <button
            type="button"
            aria-label={`Remove ${tag.label}`}
            onClick={() => startTransition(() => removeTagAction(tag.id))}
            className="px-1 text-zinc-400 hover:text-rose-600"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The gallery's cover: shown on the photographer's page, the event page and link previews. */
export interface CoverInfo {
  galleryId: string;
  /** The current cover (chosen, or picked automatically), if any. */
  photoId: string | null;
  /** True when the photographer picked it; false when it's the automatic choice. */
  chosen: boolean;
}

function PhotoCard({
  photo,
  isCover,
  onOpen,
}: {
  photo: PhotoCardData;
  isCover: boolean;
  onOpen: () => void;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <li
      className={`overflow-hidden rounded-lg border border-zinc-200 bg-white ${pending ? 'opacity-50' : ''}`}
      data-testid="gallery-photo"
    >
      <div className="relative aspect-[3/2] bg-zinc-100">
        {photo.thumbUrl ? (
          <button
            type="button"
            onClick={onOpen}
            aria-label={`View ${photo.filename ?? 'photo'} full size`}
            className="h-full w-full cursor-zoom-in"
          >
            {/* contain, not cover: portrait shots would lose the plate to the crop */}
            <img
              src={photo.thumbUrl}
              alt={photo.filename ?? 'Photo'}
              className="h-full w-full object-contain"
              loading="lazy"
            />
          </button>
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-zinc-500">
            {STATUS_LABELS[photo.status] ?? photo.status}
          </div>
        )}
        {isCover && (
          <span className="pointer-events-none absolute left-1 top-1 rounded bg-brand px-1.5 text-xs font-semibold leading-5 text-white">
            ★ Cover
          </span>
        )}
        <button
          type="button"
          aria-label={`Delete ${photo.filename ?? 'photo'}`}
          onClick={() => {
            if (confirm('Delete this photo?')) startTransition(() => deletePhotoAction(photo.id));
          }}
          className="absolute right-1 top-1 rounded bg-black/60 px-1.5 text-sm text-white hover:bg-black"
        >
          ×
        </button>
      </div>
      <div className="space-y-2 p-2">
        <p className="tabular flex justify-between text-xs text-zinc-500">
          <span>{photo.capturedAt}</span>
          <span className="truncate pl-2">{photo.filename}</span>
        </p>
        <TagList tags={photo.tags} startTransition={startTransition} />
        <TagForm photoId={photo.id} />
      </div>
    </li>
  );
}

/**
 * The original at screen size; click to see it at full resolution (scrolled to where you
 * clicked), click again to fit. Keyed by photo, so each photo opens fitted.
 */
function ZoomableImage({ src, alt }: { src: string; alt: string }) {
  const box = useRef<HTMLDivElement>(null);
  const focus = useRef({ x: 0.5, y: 0.5 });
  const [zoomed, setZoomed] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !zoomed) return;
    el.scrollLeft = focus.current.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = focus.current.y * el.scrollHeight - el.clientHeight / 2;
  }, [zoomed]);
  return (
    <div
      ref={box}
      className={`min-h-0 flex-1 ${zoomed ? 'overflow-auto' : 'flex items-center justify-center overflow-hidden p-2'}`}
    >
      <button
        type="button"
        aria-label={zoomed ? 'Fit to screen' : 'Zoom to full size'}
        className={
          zoomed
            ? 'block cursor-zoom-out'
            : 'flex h-full w-full items-center justify-center cursor-zoom-in'
        }
        onClick={(e) => {
          if (!zoomed) {
            const img = e.currentTarget.querySelector('img')!.getBoundingClientRect();
            focus.current = {
              x: Math.min(1, Math.max(0, (e.clientX - img.left) / img.width)),
              y: Math.min(1, Math.max(0, (e.clientY - img.top) / img.height)),
            };
          }
          setZoomed(!zoomed);
        }}
      >
        <img
          src={src}
          alt={alt}
          className={zoomed ? 'max-w-none' : 'max-h-full max-w-full object-contain'}
        />
      </button>
    </div>
  );
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

/** Full-screen viewer for reading plates: ← → between photos, Esc to close, tag in place. */
function Lightbox({
  photos,
  index,
  cover,
  onIndex,
  onClose,
}: {
  photos: PhotoCardData[];
  index: number;
  cover: CoverInfo;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, startTransition] = useTransition();
  const photo = photos[index]!;
  const step = (delta: number) => onIndex((index + delta + photos.length) % photos.length);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-label={`Photo ${index + 1} of ${photos.length}`}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      onKeyDown={(e) => {
        if (isTyping(e.target)) return;
        if (e.key === 'ArrowRight') step(1);
        else if (e.key === 'ArrowLeft') step(-1);
        else return;
        e.preventDefault();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-black/95 p-0 text-white backdrop:bg-black/80"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 px-3 py-2 text-sm">
          <span className="tabular text-zinc-400">
            {index + 1} / {photos.length}
          </span>
          <span className="min-w-0 flex-1 truncate">{photo.filename}</span>
          <span className="tabular text-zinc-400">{photo.capturedAt}</span>
          {cover.photoId === photo.id ? (
            <span className="flex items-center gap-2 text-amber-300">
              ★ Cover
              {cover.chosen && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => startTransition(() => clearCoverAction(cover.galleryId))}
                  className="rounded px-2 py-0.5 text-xs text-zinc-300 underline hover:text-white"
                >
                  Use automatic cover
                </button>
              )}
            </span>
          ) : (
            <button
              type="button"
              disabled={pending}
              onClick={() => startTransition(() => setCoverAction(photo.id))}
              className="rounded border border-white/30 px-2 py-0.5 text-xs hover:bg-white/10"
            >
              Set as cover
            </button>
          )}
          <button
            type="button"
            aria-label="Close"
            onClick={() => dialog.current?.close()}
            className="rounded px-2 text-xl leading-none text-zinc-300 hover:bg-white/10 hover:text-white"
          >
            ×
          </button>
        </div>
        <div className="relative flex min-h-0 flex-1">
          <ZoomableImage
            key={photo.id}
            src={originalUrl(photo.id)}
            alt={photo.filename ?? 'Photo'}
          />
          {photos.length > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous photo"
                onClick={() => step(-1)}
                className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-3 py-2 text-2xl hover:bg-black"
              >
                ‹
              </button>
              <button
                type="button"
                aria-label="Next photo"
                onClick={() => step(1)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-3 py-2 text-2xl hover:bg-black"
              >
                ›
              </button>
            </>
          )}
        </div>
        <div
          className={`mx-auto mb-3 w-full max-w-md space-y-2 rounded-lg bg-white p-2 text-ink ${pending ? 'opacity-50' : ''}`}
        >
          <TagList tags={photo.tags} startTransition={startTransition} />
          <TagForm key={photo.id} photoId={photo.id} />
        </div>
      </div>
    </dialog>
  );
}

export function PhotoGrid({ photos, cover }: { photos: PhotoCardData[]; cover: CoverInfo }) {
  const [openId, setOpenId] = useState<string | null>(null);
  // Only processed photos have an original to show.
  const viewable = photos.filter((p) => p.thumbUrl);
  const openIndex = viewable.findIndex((p) => p.id === openId);
  return (
    <>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {photos.map((photo) => (
          <PhotoCard
            key={photo.id}
            photo={photo}
            isCover={photo.id === cover.photoId}
            onOpen={() => setOpenId(photo.id)}
          />
        ))}
      </ul>
      {openIndex >= 0 && (
        <Lightbox
          photos={viewable}
          index={openIndex}
          cover={cover}
          onIndex={(i) => setOpenId(viewable[i]!.id)}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}
