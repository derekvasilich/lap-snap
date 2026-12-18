'use client';

import {
  useActionState,
  useCallback,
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
import {
  hasSuggestions,
  searchRoster,
  type Box,
  type RiderOption,
  type RosterRider,
  type StripCandidate,
  type StripFigure,
  type TagHint,
} from '@/lib/tag-hints';
import {
  clearCoverAction,
  confirmTagAction,
  confirmTagsAction,
  deletePhotoAction,
  galleryHintsAction,
  photoHintsAction,
  rejectSuggestionAction,
  removeTagAction,
  setCoverAction,
  skipRiderAction,
  tagFigureAction,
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
  /** The detected rider whose plate was read, for a close-up to check the tag against. */
  plateRiderId: string | null;
}

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Tagged by you',
  ocr: 'Plate read',
  burst: 'Same burst as a plate read',
  reid: 'Matched by kit',
  timing: 'Matched by timing',
  racer_confirmed: 'Claimed by the rider',
};

export interface PhotoCardData {
  id: string;
  status: string;
  thumbUrl: string | null;
  filename: string | null;
  capturedAt: string;
  tags: PhotoCardTag[];
  /** Untagged, suggestions to review, or riders left untagged. */
  needsTag: boolean;
}

/** Why a rider is tagged, shown under the tag: "Plate read, checked by you". */
function tagReason(tag: PhotoCardTag): string {
  const how = SOURCE_LABELS[tag.source] ?? tag.source;
  if (tag.state === 'possible') return `${how}: check it`;
  if (tag.state === 'auto') return `${how}, not checked`;
  if (tag.state === 'confirmed' && tag.source !== 'manual') {
    return `${how}, checked by you`;
  }
  return how;
}

const STATUS_LABELS: Record<string, string> = {
  uploaded: 'Waiting to process',
  processing: 'Processing…',
  hidden: 'Hidden',
};

/** Full-size original, owner only (the route checks and redirects to a signed URL). */
const originalUrl = (photoId: string) => `/api/photos/${photoId}/original`;

/** A detected rider cropped from the original, owner only. */
const cropUrl = (riderId: string, size: 's' | 'l' = 's', part?: 'plate') =>
  `/api/riders/${riderId}/crop?size=${size}${part ? `&part=${part}` : ''}`;

/** The strip's candidates as typeahead hints: typing "2" lists a suggested 219 first. */
const asHints = (figures: StripFigure[] | undefined): TagHint[] =>
  (figures ?? []).flatMap((f) =>
    f.candidates.map((c) => ({ rider: c.rider, reasons: c.reasons, score: 0 })),
  );

/**
 * The tagging box: a typeahead over the riders in the gallery's waves. A number lists plates
 * starting with it; letters search names and teams; riders in the "Could be" strip come first.
 * ↑ ↓ and Enter pick, Esc closes; typing a plate and pressing Enter (or Tag) works on its own.
 * An empty box leaves its keys to the viewer (the strip's ↑ ↓ and Enter).
 */
function TagForm({
  photoId,
  roster,
  taken,
  hints,
  dropUp = false,
  autoFocus = false,
}: {
  photoId: string;
  roster: RosterRider[];
  /** Riders already tagged in this photo. */
  taken: string[];
  /** Riders the strip suggests, ranked first as you type. */
  hints: TagHint[];
  /** Open the list above the box (the viewer's box sits at the bottom of the screen). */
  dropUp?: boolean;
  /** Focus the box straight away: the viewer, with a keyboard. */
  autoFocus?: boolean;
}) {
  const [state, action, pending] = useActionState<TagState, FormData>(tagPhotoAction, {});
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const form = useRef<HTMLFormElement>(null);
  const listId = useId();
  const takenSet = useMemo(() => new Set(taken), [taken]);
  const options = open ? searchRoster(roster, query, hints, takenSet) : [];

  // After tagging: clear the box for the next rider.
  useEffect(() => {
    if (!state.ok) return;
    setQuery('');
    setChosen('');
    setActive(-1);
  }, [state]);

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
          autoFocus={autoFocus}
          onChange={(e) => {
            setQuery(e.target.value);
            setChosen('');
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (!query.trim()) return; // the viewer's keys (↑ ↓ ↵ for the strip)
            if (e.key === 'Escape' && open) {
              e.preventDefault(); // close the list, not the viewer
              setOpen(false);
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) return setOpen(true);
              const n = options.length;
              const down = e.key === 'ArrowDown';
              if (n) setActive((i) => (down ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
            } else if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
              if (open && options[active]) {
                e.preventDefault();
                choose(options[active]);
              }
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
      {open && options.length > 0 && (
        <div
          className={`absolute inset-x-0 z-20 overflow-hidden rounded-md border border-zinc-200 bg-white text-left text-ink shadow-lg ${
            dropUp ? 'bottom-full mb-1' : 'top-9'
          }`}
        >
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
                    Could be: {option.reasons.join(' · ')}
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
          {tag.plateRiderId && tag.state !== 'confirmed' && (
            <img
              src={cropUrl(tag.plateRiderId, 's', 'plate')}
              alt={`Plate read as ${tag.label}`}
              loading="lazy"
              className="h-10 w-auto shrink-0 rounded bg-zinc-200"
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">
              {tag.state === 'possible' && '? '}
              {tag.label}
            </span>
            {tag.detail && <span className="block text-zinc-500">{tag.detail}</span>}
            <span
              className={`block ${tag.state === 'possible' ? 'text-amber-800' : 'text-zinc-500'}`}
            >
              {tagReason(tag)}
            </span>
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
  figures,
  isCover,
  onOpen,
}: {
  photo: PhotoCardData;
  roster: RosterRider[];
  /** The "Could be" strip for this photo, once loaded. */
  figures: StripFigure[] | undefined;
  isCover: boolean;
  onOpen: () => void;
}) {
  // Each unnamed rider's best guess: "219?" opens the viewer to check it.
  const guesses = (figures ?? []).flatMap((f) => f.candidates.slice(0, 1));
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
        {guesses.length > 0 && photo.thumbUrl && (
          <button
            type="button"
            onClick={onOpen}
            title="Could be: open to compare"
            className="absolute bottom-1 left-1 flex gap-1"
          >
            {guesses.map((c) => (
              <span
                key={c.rider.participantId}
                className="rounded border border-dashed border-amber-500 bg-amber-50/95 px-1.5 text-xs font-semibold leading-5 text-amber-900"
              >
                {c.rider.bib}?
              </span>
            ))}
          </button>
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
          hints={asHints(figures)}
        />
      </div>
    </li>
  );
}

/**
 * The original at screen size; click to see it at full resolution (scrolled to where you
 * clicked), click again to fit. Keyed by photo, so each photo opens fitted. ``boxes``: the
 * riders the strip is asking about, outlined (click one to ask about it instead).
 */
function ZoomableImage({
  src,
  alt,
  boxes = [],
  onPickBox,
}: {
  src: string;
  alt: string;
  boxes?: { box: Box; active: boolean }[];
  onPickBox?: (index: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const focus = useRef({ x: 0.5, y: 0.5 });
  const [zoomed, setZoomed] = useState(false);
  // Where the picture sits inside the button (it's letterboxed when fitted).
  const [frame, setFrame] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>();
  const measure = () => {
    const el = img.current;
    if (el?.complete && el.naturalWidth) {
      setFrame({
        left: el.offsetLeft,
        top: el.offsetTop,
        width: el.offsetWidth,
        height: el.offsetHeight,
      });
    }
  };
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !zoomed) return;
    el.scrollLeft = focus.current.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = focus.current.y * el.scrollHeight - el.clientHeight / 2;
  }, [zoomed]);
  useLayoutEffect(() => {
    measure();
    if (!img.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(img.current);
    return () => observer.disconnect();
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
            ? 'relative block cursor-zoom-out'
            : 'relative flex h-full w-full items-center justify-center cursor-zoom-in'
        }
        onClick={(e) => {
          if (!zoomed) {
            const rect = img.current!.getBoundingClientRect();
            focus.current = {
              x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
              y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
            };
          }
          setZoomed(!zoomed);
        }}
      >
        <img
          ref={img}
          src={src}
          alt={alt}
          onLoad={measure}
          className={zoomed ? 'max-w-none' : 'max-h-full max-w-full object-contain'}
        />
        {frame && boxes.length > 0 && (
          <span className="pointer-events-none absolute" style={frame}>
            {boxes.map(({ box: b, active }, i) => (
              <span
                key={i}
                role="presentation"
                onClick={(e) => {
                  e.stopPropagation();
                  onPickBox?.(i);
                }}
                className={`pointer-events-auto absolute cursor-pointer rounded-sm border-2 ${
                  active
                    ? 'border-amber-400 shadow-[0_0_0_9999px_rgba(0,0,0,0.25)]'
                    : 'border-white/50 border-dashed'
                }`}
                style={{
                  left: `${b.x * 100}%`,
                  top: `${b.y * 100}%`,
                  width: `${b.w * 100}%`,
                  height: `${b.h * 100}%`,
                }}
              />
            ))}
          </span>
        )}
      </button>
    </div>
  );
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

function isEmptyTagBox(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.name === 'bib' && target.value === '';
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-zinc-300 bg-zinc-50 px-1 font-sans text-zinc-600">
      {children}
    </kbd>
  );
}

function Crop({
  riderId,
  label,
  onClick,
  className = 'h-24',
}: {
  riderId: string;
  label: string;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${label}: compare side by side`}
      className="shrink-0 overflow-hidden rounded bg-zinc-800 hover:ring-2 hover:ring-amber-400"
    >
      <img src={cropUrl(riderId)} alt={label} loading="lazy" className={`${className} w-auto`} />
    </button>
  );
}

/**
 * "Could be": the rider in this photo nobody has named, next to the riders it could be, with
 * crops of each from their other photos, so socks, gloves and glasses can be compared here
 * instead of across pages.
 */
function CouldBeStrip({
  figures,
  figure,
  candidate,
  keyboard,
  busy,
  onFigure,
  onCandidate,
  onAccept,
  onReject,
  onCompare,
  onSkip,
  undo,
}: {
  figures: StripFigure[];
  figure: number;
  candidate: number;
  keyboard: boolean;
  busy: boolean;
  onFigure: (index: number) => void;
  onCandidate: (index: number) => void;
  onAccept: (index: number) => void;
  onReject: (index: number) => void;
  onCompare: (index: number, ref?: string) => void;
  /** "Not racing here": stop asking about this rider. */
  onSkip: () => void;
  /** The rider just skipped on this photo, to undo it. */
  undo: (() => void) | null;
}) {
  const f = figures[figure];
  if (!f && !undo) return null;
  const undoLine = undo && (
    <p className="flex items-center justify-between gap-2 rounded bg-white/5 px-2 py-1 text-xs text-zinc-300">
      Skipped: not racing here.
      <button type="button" onClick={undo} className="font-semibold text-amber-300 underline">
        Undo
      </button>
    </p>
  );
  if (!f) {
    return (
      <aside
        aria-label="Could be"
        className="shrink-0 space-y-3 border-t border-white/10 bg-zinc-900 p-3 text-sm lg:w-96 lg:border-l lg:border-t-0"
      >
        {undoLine}
      </aside>
    );
  }
  const skipButton = (
    <button
      type="button"
      disabled={busy}
      onClick={onSkip}
      title="A spectator, someone behind the tape: don't ask about them again"
      className="rounded border border-white/20 px-2 py-0.5 text-xs text-zinc-300 hover:bg-white/10"
    >
      Not racing here{keyboard ? ' ⌘⌫' : ''}
    </button>
  );
  return (
    <aside
      aria-label="Could be"
      className={`max-h-[42vh] shrink-0 space-y-3 overflow-y-auto border-t border-white/10 bg-zinc-900 p-3 text-sm lg:max-h-none lg:w-96 lg:border-l lg:border-t-0 ${busy ? 'opacity-60' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-amber-300">
          {f.candidates.length ? 'Could be' : 'Who’s this?'}
        </h2>
        {figures.length > 1 && (
          <div className="flex items-center gap-1 text-xs text-zinc-400">
            <button
              type="button"
              aria-label="Previous rider"
              onClick={() => onFigure((figure - 1 + figures.length) % figures.length)}
              className="rounded px-1.5 hover:bg-white/10"
            >
              ‹
            </button>
            Rider {figure + 1} of {figures.length}
            <button
              type="button"
              aria-label="Next rider"
              onClick={() => onFigure((figure + 1) % figures.length)}
              className="rounded px-1.5 hover:bg-white/10"
            >
              ›
            </button>
          </div>
        )}
      </div>
      <div className="flex items-end gap-3">
        <Crop
          riderId={f.riderId}
          label="This rider"
          className="h-40"
          onClick={() => onCompare(candidate)}
        />
        <div className="space-y-2 pb-1 text-xs text-zinc-400">
          <p>
            {f.candidates.length
              ? 'This rider, outlined on the photo. Click a photo to compare side by side.'
              : 'No guesses for this rider, outlined on the photo. Type their plate or name, or skip them if they’re not racing here.'}
          </p>
          {skipButton}
        </div>
      </div>
      {undoLine}
      <ol className="space-y-2">
        {f.candidates.map((c, i) => (
          <li
            key={c.rider.participantId}
            onClick={() => onCandidate(i)}
            aria-current={i === candidate}
            className={`cursor-pointer space-y-1.5 rounded-lg border p-2 ${
              i === candidate
                ? 'border-amber-400 bg-white/5'
                : 'border-white/10 hover:border-white/30'
            }`}
          >
            <p className="flex items-baseline justify-between gap-2">
              <span className="truncate font-semibold">
                #{c.rider.bib} {c.rider.fullName}
              </span>
              <span className="shrink-0 truncate text-xs text-zinc-400">
                {c.rider.team ?? c.rider.raceName}
              </span>
            </p>
            <p className="text-xs text-amber-300">{c.reasons.join(' · ')}</p>
            {c.sameTeamAs && (
              <p className="text-xs text-rose-300">
                Same team as #{c.sameTeamAs}: check socks, gloves, glasses
              </p>
            )}
            {c.refs.length > 0 ? (
              <div className="flex gap-1.5 overflow-x-auto">
                {c.refs.map((ref) => (
                  <Crop
                    key={ref}
                    riderId={ref}
                    label={`#${c.rider.bib} in another photo`}
                    onClick={() => onCompare(i, ref)}
                  />
                ))}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">No confirmed photos of them yet</p>
            )}
            <div className="flex gap-2 pt-0.5">
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  onAccept(i);
                }}
                className="rounded bg-emerald-600 px-2 py-0.5 text-xs font-semibold hover:bg-emerald-500"
              >
                Yes, it’s them{keyboard && i === candidate ? ' ↵' : ''}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  onReject(i);
                }}
                className="rounded border border-white/20 px-2 py-0.5 text-xs hover:bg-white/10"
              >
                Not them{keyboard && i === candidate ? ' ⇧⌫' : ''}
              </button>
            </div>
          </li>
        ))}
      </ol>
      {keyboard && (
        <p className="text-[11px] leading-5 text-zinc-500">
          {f.candidates.length > 0 && (
            <>
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> choose · <Kbd>↵</Kbd> yes · <Kbd>⇧</Kbd> <Kbd>⌫</Kbd> not
              them · <Kbd>Space</Kbd> compare ·{' '}
            </>
          )}
          <Kbd>⌘</Kbd>/<Kbd>Ctrl</Kbd> <Kbd>⌫</Kbd> not racing here
          {figures.length > 1 && (
            <>
              {' '}
              · <Kbd>[</Kbd> <Kbd>]</Kbd> other riders
            </>
          )}
          .{f.candidates.length > 0 && ' Or type the plate if it’s none of them.'}
        </p>
      )}
    </aside>
  );
}

/** The rider in this photo and the candidate in another, big, side by side. */
function CompareView({
  unknown,
  candidate,
  refId,
  onClose,
}: {
  unknown: string;
  candidate: StripCandidate;
  refId: string | null;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-label="Compare"
      onClick={onClose}
      className="absolute inset-0 z-30 flex flex-col bg-black/95 p-3"
    >
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
        {[
          { id: unknown, label: 'This photo' },
          {
            id: refId,
            label: `#${candidate.rider.bib} ${candidate.rider.fullName}, another photo`,
          },
        ].map((side) => (
          <figure key={side.label} className="flex min-h-0 flex-col items-center gap-2">
            {side.id ? (
              <img
                src={cropUrl(side.id, 'l')}
                alt={side.label}
                className="min-h-0 flex-1 rounded object-contain"
              />
            ) : (
              <p className="flex flex-1 items-center text-zinc-500">
                No confirmed photos of them yet
              </p>
            )}
            <figcaption className="text-sm text-zinc-300">{side.label}</figcaption>
          </figure>
        ))}
      </div>
      <p className="pt-2 text-center text-xs text-zinc-500">Click or press Esc to go back</p>
    </div>
  );
}

/** Full-screen viewer for reading plates: ← → between photos, Esc to close, tag in place. */
function Lightbox({
  photos,
  roster,
  index,
  cover,
  figures,
  onFigures,
  onRefresh,
  onIndex,
  onClose,
}: {
  photos: PhotoCardData[];
  roster: RosterRider[];
  index: number;
  cover: CoverInfo;
  /** The "Could be" strip for the photo shown. */
  figures: StripFigure[];
  /** Update the strip straight away (the server catches up in onRefresh). */
  onFigures: (photoId: string, figures: StripFigure[]) => void;
  onRefresh: (photoId: string) => void;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, startTransition] = useTransition();
  const photo = photos[index]!;
  const step = (delta: number) => onIndex((index + delta + photos.length) % photos.length);
  // ⌘/Ctrl+Enter confirms what's waiting on this photo: suggestions and unchecked reads.
  const suggested = photo.tags
    .filter((t) => t.state === 'possible' || t.state === 'auto')
    .map((t) => t.id);
  // Typing straight away needs a keyboard; on a phone it would cover the photo.
  const [keyboard] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches,
  );
  // Which rider the strip is asking about, and which candidate is highlighted (per photo).
  const [pick, setPick] = useState({ photoId: photo.id, figure: 0, candidate: 0 });
  const here = pick.photoId === photo.id ? pick : { photoId: photo.id, figure: 0, candidate: 0 };
  const figure = Math.min(here.figure, Math.max(0, figures.length - 1));
  const current = figures[figure];
  const candidate = Math.min(here.candidate, Math.max(0, (current?.candidates.length ?? 1) - 1));
  const choose = (next: { figure?: number; candidate?: number }) =>
    setPick({ photoId: photo.id, figure, candidate, ...next });
  const [compare, setCompare] = useState<{ candidate: number; ref: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const accept = (i: number) => {
    const c = current?.candidates[i];
    if (!current || !c) return;
    setCompare(null);
    setError(null);
    onFigures(
      photo.id,
      figures.filter((_, n) => n !== figure),
    );
    setPick({ photoId: photo.id, figure, candidate: 0 });
    startTransition(async () => {
      if (c.tagId) await confirmTagAction(c.tagId);
      else {
        const result = await tagFigureAction(
          photo.id,
          c.rider.participantId,
          c.rider.bib,
          current.riderId,
        );
        if (result.error) setError(result.error);
      }
      onRefresh(photo.id);
    });
  };
  const reject = (i: number) => {
    const c = current?.candidates[i];
    if (!current || !c) return;
    setCompare(null);
    const left = current.candidates.filter((_, n) => n !== i);
    onFigures(
      photo.id,
      left.length
        ? figures.map((f, n) => (n === figure ? { ...f, candidates: left } : f))
        : figures.filter((_, n) => n !== figure),
    );
    choose({ candidate: Math.min(i, Math.max(0, left.length - 1)) });
    startTransition(async () => {
      if (c.tagId) await removeTagAction(c.tagId);
      else await rejectSuggestionAction(photo.id, c.rider.participantId);
      onRefresh(photo.id);
    });
  };
  // The rider last skipped on this photo, so it can be undone.
  const [skipped, setSkipped] = useState<{ photoId: string; riderId: string } | null>(null);
  const skip = () => {
    if (!current) return;
    setCompare(null);
    setSkipped({ photoId: photo.id, riderId: current.riderId });
    onFigures(
      photo.id,
      figures.filter((_, n) => n !== figure),
    );
    setPick({ photoId: photo.id, figure, candidate: 0 });
    startTransition(async () => {
      await skipRiderAction(current.riderId, true);
      onRefresh(photo.id);
    });
  };
  const undoSkip =
    skipped?.photoId === photo.id
      ? () => {
          const { riderId } = skipped;
          setSkipped(null);
          startTransition(async () => {
            await skipRiderAction(riderId, false);
            onRefresh(photo.id);
          });
        }
      : null;
  const openCompare = (i: number, ref?: string) => {
    const c = current?.candidates[i];
    if (!c) return;
    choose({ candidate: i });
    setCompare({ candidate: i, ref: ref ?? c.refs[0] ?? null });
  };

  useEffect(() => {
    const el = dialog.current;
    if (!el || el.open) return;
    el.showModal();
    // showModal focuses the first button; with a keyboard, start in the tagging box.
    if (keyboard) el.querySelector<HTMLInputElement>('input[name="bib"]')?.focus();
  }, [keyboard]);

  // A new photo: no compare view left over from the last one.
  const [shownId, setShownId] = useState(photo.id);
  if (shownId !== photo.id) {
    setShownId(photo.id);
    setCompare(null);
    setError(null);
  }

  return (
    <dialog
      ref={dialog}
      aria-label={`Photo ${index + 1} of ${photos.length}`}
      onClose={onClose}
      onCancel={(e) => {
        // Esc closes the compare view first, then the viewer.
        if (compare) {
          e.preventDefault();
          setCompare(null);
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      onKeyDown={(e) => {
        // ⌘/Ctrl+Enter: confirm this photo's suggestions.
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          if (suggested.length) startTransition(() => confirmTagsAction(suggested));
          return;
        }
        if (isTyping(e.target) && !isEmptyTagBox(e.target)) return;
        const onButton = e.target instanceof HTMLButtonElement;
        // The strip, from an empty tagging box: ↑ ↓ choose, ↵ yes, ⇧⌫ not them, Space compare.
        if (current) {
          const n = current.candidates.length;
          let handled = true;
          if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) skip();
          else if (n === 0 && e.key !== ']' && e.key !== '[') handled = false;
          else if (e.key === 'ArrowDown') choose({ candidate: (candidate + 1) % n });
          else if (e.key === 'ArrowUp') choose({ candidate: (candidate - 1 + n) % n });
          else if (e.key === 'Enter' && !onButton) accept(candidate);
          else if (e.key === 'Backspace' && e.shiftKey) reject(candidate);
          else if (e.key === ' ' && !onButton) {
            if (compare) setCompare(null);
            else openCompare(candidate);
          } else if (e.key === ']') choose({ figure: (figure + 1) % figures.length, candidate: 0 });
          else if (e.key === '[')
            choose({ figure: (figure - 1 + figures.length) % figures.length, candidate: 0 });
          else handled = false;
          if (handled) {
            e.preventDefault();
            return;
          }
        }
        // ← → move between photos, also from the tagging box while it's empty.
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
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="relative flex min-h-0 flex-1">
            <ZoomableImage
              key={photo.id}
              src={originalUrl(photo.id)}
              alt={photo.filename ?? 'Photo'}
              boxes={figures.map((f, i) => ({ box: f.bbox, active: i === figure }))}
              onPickBox={(i) => choose({ figure: i, candidate: 0 })}
            />
            {compare && current?.candidates[compare.candidate] && (
              <CompareView
                unknown={current.riderId}
                candidate={current.candidates[compare.candidate]!}
                refId={compare.ref}
                onClose={() => setCompare(null)}
              />
            )}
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
          <CouldBeStrip
            figures={figures}
            figure={figure}
            candidate={candidate}
            keyboard={keyboard}
            busy={pending}
            onFigure={(i) => choose({ figure: i, candidate: 0 })}
            onCandidate={(i) => choose({ candidate: i })}
            onAccept={accept}
            onReject={reject}
            onCompare={openCompare}
            onSkip={skip}
            undo={undoSkip}
          />
        </div>
        <div
          className={`mx-auto mb-3 mt-3 w-full max-w-md space-y-2 rounded-lg bg-white p-2 text-ink ${pending ? 'opacity-50' : ''}`}
        >
          <TagList tags={photo.tags} startTransition={startTransition} />
          {error && (
            <p className="text-xs text-rose-600" role="alert">
              {error}
            </p>
          )}
          <TagForm
            key={photo.id}
            photoId={photo.id}
            roster={roster}
            taken={photo.tags.map((t) => t.participantId)}
            hints={asHints(figures)}
            dropUp
            autoFocus={keyboard}
          />
          {keyboard && (
            <p className="hidden text-center text-[11px] text-zinc-500 sm:block">
              Type a plate or name · <Kbd>↵</Kbd> {current ? 'yes / tag' : 'tag'} · <Kbd>←</Kbd>{' '}
              <Kbd>→</Kbd> photos
              {suggested.length > 0 && (
                <>
                  {' '}
                  · <Kbd>⌘</Kbd>/<Kbd>Ctrl</Kbd> <Kbd>↵</Kbd> confirm {suggested.length} tag
                  {suggested.length === 1 ? '' : 's'}
                </>
              )}{' '}
              · <Kbd>Esc</Kbd> close
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}

/** Has a tag LapSnap made public that the photographer hasn't looked at. */
const isUnchecked = (p: PhotoCardData) => p.tags.some((t) => t.state === 'auto');

type Show = 'all' | 'suggested' | 'unsuggested' | 'tagged' | 'unchecked';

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
  const [show, setShow] = useState<Show>('all');
  const [confirming, startConfirm] = useTransition();
  // While the viewer is open the list holds still: a photo you just tagged stays where it is
  // (and ← → keep working) until you close the viewer.
  const [frozen, setFrozen] = useState<string[] | null>(null);

  // The "Could be" strip for every photo: loaded after the page (it compares kit across the
  // gallery), and again for the whole gallery whenever any tags change: a rider tagged in one
  // photo is a look-alike to suggest in the rest.
  const galleryId = cover.galleryId;
  const [hints, setHints] = useState<Record<string, StripFigure[]> | null>(null);
  const loads = useRef(0);
  const loadAll = useCallback(() => {
    const load = ++loads.current;
    // Only the latest load lands: an older one could undo a newer tag's strip.
    galleryHintsAction(galleryId).then(
      (all) => load === loads.current && setHints(all),
      () => load === loads.current && setHints((h) => h ?? {}),
    );
  }, [galleryId]);
  useEffect(loadAll, [loadAll]);
  const setFigures = useCallback(
    (id: string, figures: StripFigure[]) => setHints((h) => ({ ...h, [id]: figures })),
    [],
  );
  const refreshPhoto = useCallback(
    (id: string) => {
      photoHintsAction(id).then(
        (figures) => setFigures(id, figures),
        () => undefined,
      );
    },
    [setFigures],
  );
  const signatures = useMemo(
    () => new Map(photos.map((p) => [p.id, p.tags.map((t) => `${t.id}:${t.state}`).join()])),
    [photos],
  );
  const seen = useRef(signatures);
  useEffect(() => {
    const before = seen.current;
    seen.current = signatures;
    const changed = [...signatures].some(([id, signature]) => {
      const was = before.get(id);
      return was !== undefined && was !== signature;
    });
    if (changed) loadAll();
  }, [signatures, loadAll]);

  const suggested = (p: PhotoCardData) => hasSuggestions(p, hints?.[p.id]);
  const todo = photos.filter((p) => p.needsTag);
  const counts = {
    all: photos.length,
    suggested: hints ? todo.filter(suggested).length : null,
    unsuggested: hints ? todo.filter((p) => !suggested(p)).length : null,
    tagged: photos.length - todo.length,
    unchecked: photos.filter(isUnchecked).length,
  };
  const byId = new Map(photos.map((p) => [p.id, p]));
  const shown = frozen
    ? frozen.flatMap((id) => byId.get(id) ?? [])
    : show === 'all'
      ? photos
      : show === 'tagged'
        ? photos.filter((p) => !p.needsTag)
        : show === 'unchecked'
          ? photos.filter(isUnchecked)
          : todo.filter((p) => (show === 'suggested') === suggested(p));
  // Only processed photos have an original to show.
  const viewable = shown.filter((p) => p.thumbUrl);
  const openIndex = viewable.findIndex((p) => p.id === openId);
  const open = (id: string) => {
    setFrozen(shown.map((p) => p.id));
    setOpenId(id);
  };
  const options: { value: Show; label: string; title?: string }[] = [
    { value: 'all', label: `All (${counts.all})` },
    {
      value: 'suggested',
      label: `Has suggestions (${counts.suggested ?? '…'})`,
      title: 'Needs a tag, and LapSnap has a guess for you to check',
    },
    {
      value: 'unsuggested',
      label: `No suggestions (${counts.unsuggested ?? '…'})`,
      title: 'Needs a tag, and you’ll have to type the plate or name',
    },
    {
      value: 'tagged',
      label: `Tagged (${counts.tagged})`,
      title: 'Every rider in the photo is tagged',
    },
    {
      value: 'unchecked',
      label: `Not checked (${counts.unchecked})`,
      title: 'Tagged by LapSnap and public, but you haven’t looked: check the plate reads',
    },
  ];
  // "All look right": every unchecked tag on the photos shown.
  const uncheckedIds = shown.flatMap((p) =>
    p.tags.filter((t) => t.state === 'auto').map((t) => t.id),
  );
  return (
    <>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1 text-sm">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            title={option.title}
            aria-pressed={show === option.value}
            disabled={
              (option.value === 'suggested' || option.value === 'unsuggested') && hints === null
            }
            onClick={() => setShow(option.value)}
            className={`rounded-full border px-3 py-1 disabled:opacity-50 ${
              show === option.value
                ? 'border-ink bg-ink text-white'
                : 'border-zinc-300 text-zinc-700 hover:border-zinc-500'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      {show === 'unchecked' && uncheckedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>
            LapSnap tagged these from confident plate reads, and riders can already see them.
            Compare each tag with its plate; fix any that are wrong.
          </span>
          <button
            type="button"
            disabled={confirming}
            onClick={() => startConfirm(() => confirmTagsAction(uncheckedIds))}
            className="rounded-md bg-ink px-3 py-1 font-semibold text-white disabled:opacity-60"
          >
            {confirming ? 'Saving…' : `All ${uncheckedIds.length} look right`}
          </button>
        </div>
      )}
      {shown.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 p-6 text-center text-zinc-500">
          {show === 'tagged'
            ? 'Nothing fully tagged yet.'
            : show === 'unchecked'
              ? 'Every tag LapSnap made is checked.'
              : show === 'suggested' && counts.unsuggested
                ? 'No suggestions left to check. The rest need a plate or name typed in.'
                : 'Every photo is tagged. Nice work!'}
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {shown.map((photo) => (
            <PhotoCard
              key={photo.id}
              photo={photo}
              roster={roster}
              figures={hints?.[photo.id]}
              isCover={photo.id === cover.photoId}
              onOpen={() => open(photo.id)}
            />
          ))}
        </ul>
      )}
      {openIndex >= 0 && (
        <Lightbox
          photos={viewable}
          roster={roster}
          index={openIndex}
          cover={cover}
          figures={hints?.[viewable[openIndex]!.id] ?? []}
          onFigures={setFigures}
          onRefresh={refreshPhoto}
          onIndex={(i) => setOpenId(viewable[i]!.id)}
          onClose={() => {
            setOpenId(null);
            setFrozen(null);
          }}
        />
      )}
    </>
  );
}
