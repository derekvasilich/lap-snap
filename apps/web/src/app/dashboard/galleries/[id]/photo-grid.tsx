'use client';

import {
  useActionState,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type TransitionStartFunction,
} from 'react';
import { flushSync } from 'react-dom';
import { searchRoster, type RiderOption, type RosterRider, type TagHint } from '@/lib/tag-hints';
import {
  clearCoverAction,
  confirmTagAction,
  deletePhotoAction,
  removeTagAction,
  setCoverAction,
  tagHintsAction,
  tagPhotoAction,
  type TagState,
} from './photo-actions';

export interface PhotoCardTag {
  id: string;
  participantId: string;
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

/**
 * The tagging box: a typeahead over the riders in the gallery's waves. Empty, it shows who the
 * photo could be ("Could be": partial plates, jersey text and kit, fetched on first focus);
 * a number lists plates starting with it; letters search names and teams. ↑ ↓ and Enter pick,
 * Esc closes; typing a plate and pressing Enter (or Tag) still works on its own.
 */
function TagForm({
  photoId,
  roster,
  taken,
  dropUp = false,
}: {
  photoId: string;
  roster: RosterRider[];
  /** Riders already tagged in this photo. */
  taken: string[];
  /** Open the list above the box (the viewer's box sits at the bottom of the screen). */
  dropUp?: boolean;
}) {
  const [state, action, pending] = useActionState<TagState, FormData>(tagPhotoAction, {});
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [hints, setHints] = useState<TagHint[] | null>(null);
  const [loading, setLoading] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const listId = useId();
  const takenSet = useMemo(() => new Set(taken), [taken]);
  const options = open ? searchRoster(roster, query, hints ?? [], takenSet) : [];
  const empty = query.trim() === '';

  // After tagging: clear the box; suggestions change with every tag, so fetch them again.
  useEffect(() => {
    if (!state.ok) return;
    setQuery('');
    setChosen('');
    setHints(null);
    setActive(-1);
  }, [state]);

  const showList = () => {
    setOpen(true);
    if (hints === null && !loading) {
      setLoading(true);
      tagHintsAction(photoId)
        .then(setHints, () => setHints([]))
        .finally(() => setLoading(false));
    }
  };
  const choose = (option: RiderOption) => {
    flushSync(() => {
      setQuery(option.rider.bib);
      setChosen(option.rider.participantId);
      setOpen(false);
    });
    form.current?.requestSubmit();
  };

  return (
    <form ref={form} action={action} className="relative space-y-1">
      <input type="hidden" name="photoId" value={photoId} />
      <input type="hidden" name="participantId" value={chosen} />
      <div className="flex gap-1">
        <input
          name="bib"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setChosen('');
            setActive(0);
            showList();
          }}
          onFocus={showList}
          onClick={showList}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && open) {
              e.preventDefault(); // close the list, not the viewer
              setOpen(false);
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) return showList();
              const n = options.length;
              const down = e.key === 'ArrowDown';
              if (n) setActive((i) => (down ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
            } else if (e.key === 'Enter' && open && options[active]) {
              e.preventDefault();
              choose(options[active]);
            }
          }}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && options.length > 0}
          aria-controls={listId}
          aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
          inputMode="text"
          autoComplete="off"
          placeholder="Plate # or name"
          aria-label="Plate number or rider name"
          className="w-full min-w-0 rounded-md border border-zinc-300 px-2 py-1 text-sm placeholder:text-zinc-400"
        />
        <button
          type="submit"
          disabled={pending || !query.trim()}
          className="rounded-md bg-ink px-2 py-1 text-xs font-semibold text-white disabled:opacity-60"
        >
          Tag
        </button>
      </div>
      {open && (options.length > 0 || (empty && (loading || hints !== null))) && (
        <div
          className={`absolute inset-x-0 z-20 overflow-hidden rounded-md border border-zinc-200 bg-white text-left text-ink shadow-lg ${
            dropUp ? 'bottom-full mb-1' : 'top-9'
          }`}
        >
          {empty && (
            <p className="px-2 pt-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">
              {loading
                ? 'Looking at this photo…'
                : options.length
                  ? 'Could be'
                  : 'No suggestions: type a plate number or name'}
            </p>
          )}
          <ul
            id={listId}
            role="listbox"
            aria-label="Riders"
            className="max-h-72 overflow-y-auto py-1"
          >
            {options.map((option, i) => (
              <li
                key={option.rider.participantId}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                // mousedown, not click: the box would blur (and the list close) first
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(option);
                }}
                onMouseEnter={() => setActive(i)}
                className={`cursor-pointer px-2 py-1 text-xs ${i === active ? 'bg-zinc-100' : ''}`}
              >
                <span className="block truncate font-semibold">
                  #{option.rider.bib} {option.rider.fullName}
                </span>
                <span className="block truncate text-zinc-500">
                  {option.rider.team ?? option.rider.raceName}
                </span>
                {option.reasons.length > 0 && (
                  <span className="block truncate text-amber-800">
                    {option.reasons.join(' · ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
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
  roster,
  isCover,
  onOpen,
}: {
  photo: PhotoCardData;
  roster: RosterRider[];
  isCover: boolean;
  onOpen: () => void;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <li
      className={`rounded-lg border border-zinc-200 bg-white ${pending ? 'opacity-50' : ''}`}
      data-testid="gallery-photo"
    >
      {/* Rounded corners clipped here, not on the card: the tag list drops below it. */}
      <div className="relative aspect-[3/2] overflow-hidden rounded-t-lg bg-zinc-100">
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
        <TagForm
          photoId={photo.id}
          roster={roster}
          taken={photo.tags.map((t) => t.participantId)}
        />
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
  roster,
  index,
  cover,
  onIndex,
  onClose,
}: {
  photos: PhotoCardData[];
  roster: RosterRider[];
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
          <TagForm
            key={photo.id}
            photoId={photo.id}
            roster={roster}
            taken={photo.tags.map((t) => t.participantId)}
            dropUp
          />
        </div>
      </div>
    </dialog>
  );
}

export function PhotoGrid({
  photos,
  roster,
  cover,
}: {
  photos: PhotoCardData[];
  /** The riders in the gallery's waves, for the tagging box. */
  roster: RosterRider[];
  cover: CoverInfo;
}) {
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
            roster={roster}
            isCover={photo.id === cover.photoId}
            onOpen={() => setOpenId(photo.id)}
          />
        ))}
      </ul>
      {openIndex >= 0 && (
        <Lightbox
          photos={viewable}
          roster={roster}
          index={openIndex}
          cover={cover}
          onIndex={(i) => setOpenId(viewable[i]!.id)}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}
