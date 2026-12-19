'use client';
import Link from 'next/link';
import { useActionState, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  Checkbox,
  checkedOf,
  Field,
  FormMessage,
  inputClass,
  SubmitButton,
  valueOf,
} from '@/components/form';
import { RegionOptions } from '@/components/region-options';
import { KIT_RETENTION_DAYS } from '@/lib/policies';
import { routes, TIPS } from '@/lib/routes';
import { disciplineLabel } from '@/lib/format';
import { MAX_PACKAGES, type PhotoPackage } from '@lapsnap/core';
import type { WaveOption } from '@/lib/photographer';
import { centsToDollars, DISCIPLINES, type FormState } from '@/lib/schemas';
import {
  createEventAction,
  createGalleryAction,
  importEventAction,
  updateGalleryAction,
  uploadResultsAction,
} from '../actions';

export interface GalleryFormValues {
  title?: string | null;
  singlePriceCents: number;
  wholeRaceBundlePriceCents?: number | null;
  packages?: PhotoPackage[];
  hubVisibility?: boolean;
  crossPhotographerBundles?: boolean;
  accreditationConfirmed?: boolean;
  kitMatching?: boolean;
  /** Races the gallery is limited to; empty or missing means the whole event. */
  raceIds?: string[];
}

/** Up to MAX_PACKAGES "5 photos for $35" rows; blank rows are ignored. */
function PackageDeals({ saved, state }: { saved: PhotoPackage[]; state: FormState }) {
  const sent = state.values;
  const counts = sent ? ((sent.packageCount as string[] | undefined) ?? []) : null;
  const prices = sent ? ((sent.packagePrice as string[] | undefined) ?? []) : null;
  const error = state.fieldErrors?.packages;
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">Package deals (optional)</legend>
      <p className="text-xs text-zinc-500">
        Any photos from this gallery count. Buyers always get the cheapest price: 4 photos at a
        5-photo package price get the fifth free.
      </p>
      <div className="space-y-2">
        {Array.from({ length: MAX_PACKAGES }, (_, i) => (
          <div key={i} className="flex items-center gap-2 text-sm">
            <span className="w-20 shrink-0">
              <input
                name="packageCount"
                aria-label={`Package ${i + 1}: number of photos`}
                inputMode="numeric"
                placeholder={i === 0 ? '5' : ''}
                defaultValue={counts ? (counts[i] ?? '') : (saved[i]?.photoCount.toString() ?? '')}
                className={inputClass}
              />
            </span>
            <span>photos for $</span>
            <span className="w-28 shrink-0">
              <input
                name="packagePrice"
                aria-label={`Package ${i + 1}: price`}
                inputMode="decimal"
                placeholder={i === 0 ? '35' : ''}
                defaultValue={prices ? (prices[i] ?? '') : centsToDollars(saved[i]?.priceCents)}
                className={inputClass}
              />
            </span>
          </div>
        ))}
      </div>
      {error && (
        <p className="text-sm text-rose-600" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** "Which waves did you shoot?": narrows plate reading to the riders who could be in shot. */
function WaveChoice({
  waves,
  selected,
  state,
}: {
  waves: WaveOption[];
  selected: string[];
  state: FormState;
}) {
  const scope = new Set(selected);
  const error = state.fieldErrors?.waves;
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">Which waves did you shoot?</legend>
      <p className="text-xs text-zinc-500">
        Plate reading only looks for riders in the waves you tick, so it makes fewer wrong matches.
        Leave them all ticked if you shot the whole day.
      </p>
      <input type="hidden" name="wavesShown" value="1" />
      <div className="grid gap-2 sm:grid-cols-2">
        {waves.map((wave) => {
          const value = wave.raceIds.join(',');
          const checked = scope.size === 0 || wave.raceIds.some((id) => scope.has(id));
          return (
            <label key={value} className="flex gap-3">
              <input
                type="checkbox"
                name="waves"
                value={value}
                defaultChecked={checkedOf(state, 'waves', checked, value)}
                className="mt-1 h-4 w-4 accent-brand"
              />
              <span>
                <span className="block text-sm font-semibold">
                  {wave.label}
                  {wave.youth && (
                    <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">
                      Youth
                    </span>
                  )}
                </span>
                {wave.detail && <span className="block text-xs text-zinc-500">{wave.detail}</span>}
              </span>
            </label>
          );
        })}
      </div>
      {error && (
        <p className="text-sm text-rose-600" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** Look-alike suggestions: on by default, never with youth waves ticked. */
function KitMatchingChoice({
  youthWaves,
  defaultChecked,
  state,
}: {
  youthWaves: string[];
  defaultChecked: boolean;
  state: FormState;
}) {
  const label = 'Look-alike suggestions (kit matching)';
  const hint =
    'Suggests riders whose plate isn’t visible, from the kit they wear in your other photos. ' +
    `The kit data is deleted ${KIT_RETENTION_DAYS} days after you publish. ` +
    'Turn it off if you know riders under 18 are in this gallery.';
  if (youthWaves.length === 0) {
    return (
      <Checkbox
        name="kitMatching"
        state={state}
        defaultChecked={defaultChecked}
        label={label}
        hint={hint}
      />
    );
  }
  return (
    <div>
      {/* Keeps the setting for when the youth waves come out. */}
      {defaultChecked && <input type="hidden" name="kitMatching" value="on" />}
      <label className="flex gap-3 opacity-60">
        <input type="checkbox" disabled className="mt-1 h-4 w-4" />
        <span className="block text-sm font-semibold">{label}: off</span>
      </label>
      <p
        role="note"
        className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
      >
        Off because this gallery includes youth waves ({youthWaves.join(', ')}). LapSnap never
        matches minors by what they wear. Plate reading still works. Shot adult waves too? Put the
        youth waves in a gallery of their own to keep look-alike suggestions for the rest.{' '}
        <Link href={routes.photographerTips(TIPS.youth)} className="underline" target="_blank">
          How
        </Link>
      </p>
    </div>
  );
}

/** Youth waves ticked in the form (every wave counts when there's no choice to make). */
function tickedYouth(waves: WaveOption[], ticked: (value: string) => boolean): string[] {
  return waves
    .filter((w) => w.youth && (waves.length < 2 || ticked(w.raceIds.join(','))))
    .map((w) => w.label);
}

/** Create (with eventSlug) or edit (with galleryId) a gallery's settings. */
export function GalleryForm({
  eventSlug,
  galleryId,
  accreditation,
  waves = [],
  defaults,
}: {
  eventSlug?: string;
  galleryId?: string;
  accreditation: { required: boolean; url: string | null };
  /** The event's waves; the choice only appears when there are two or more. */
  waves?: WaveOption[];
  defaults: GalleryFormValues;
}) {
  const [state, action] = useActionState<FormState, FormData>(
    galleryId ? updateGalleryAction : createGalleryAction,
    {},
  );
  const scope = new Set(defaults.raceIds ?? []);
  const [youthWaves, setYouthWaves] = useState(() =>
    tickedYouth(waves, (value) =>
      checkedOf(
        state,
        'waves',
        scope.size === 0 || value.split(',').some((id) => scope.has(id)),
        value,
      ),
    ),
  );
  const onChange = (e: FormEvent<HTMLFormElement>) => {
    const ticked = new Set(new FormData(e.currentTarget).getAll('waves').map(String));
    setYouthWaves(tickedYouth(waves, (value) => ticked.has(value)));
  };
  return (
    <form
      action={action}
      onChange={onChange}
      className="space-y-5 rounded-xl border border-zinc-200 bg-white p-6"
    >
      <FormMessage state={state} />
      {eventSlug && <input type="hidden" name="eventSlug" value={eventSlug} />}
      {galleryId && <input type="hidden" name="galleryId" value={galleryId} />}
      <Field
        label="Gallery title (optional)"
        name="title"
        state={state}
        hint="e.g. Youth waves, or The run-up. Also its web address, until you publish."
      >
        <input
          id="title"
          name="title"
          defaultValue={valueOf(state, 'title', defaults.title)}
          className={inputClass}
        />
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="Price per photo (CAD)"
          name="singlePrice"
          state={state}
          hint="You receive this full amount."
        >
          <input
            id="singlePrice"
            name="singlePrice"
            required
            inputMode="decimal"
            defaultValue={valueOf(state, 'singlePrice', centsToDollars(defaults.singlePriceCents))}
            className={inputClass}
          />
        </Field>
        <Field
          label="All my photos of a rider (optional)"
          name="wholeRaceBundlePrice"
          state={state}
          hint="One price for every photo of one rider."
        >
          <input
            id="wholeRaceBundlePrice"
            name="wholeRaceBundlePrice"
            inputMode="decimal"
            defaultValue={valueOf(
              state,
              'wholeRaceBundlePrice',
              centsToDollars(defaults.wholeRaceBundlePriceCents),
            )}
            className={inputClass}
          />
        </Field>
      </div>
      <PackageDeals saved={defaults.packages ?? []} state={state} />
      {waves.length > 1 && (
        <WaveChoice waves={waves} selected={defaults.raceIds ?? []} state={state} />
      )}
      <KitMatchingChoice
        youthWaves={youthWaves}
        defaultChecked={defaults.kitMatching ?? true}
        state={state}
      />
      <Checkbox
        name="hubVisibility"
        state={state}
        defaultChecked={defaults.hubVisibility ?? true}
        label="Show my photos on results and Race Stories"
        hint="Racers find photos from their results page. Turn off to share only your own gallery link."
      />
      <Checkbox
        name="crossPhotographerBundles"
        state={state}
        defaultChecked={defaults.crossPhotographerBundles ?? false}
        label="Include my photos in multi-photographer bundles"
        hint="Off by default. Each photographer's share is split by list price."
      />
      {accreditation.required && (
        <Checkbox
          name="accreditationConfirmed"
          state={state}
          defaultChecked={defaults.accreditationConfirmed ?? false}
          label="I have media accreditation for this event"
          hint={
            accreditation.url
              ? `Required by the organizer to sell photos. Apply: ${accreditation.url}`
              : 'Required by the organizer to sell photos.'
          }
        />
      )}
      <SubmitButton>{galleryId ? 'Save settings' : 'Create gallery'}</SubmitButton>
    </form>
  );
}

function RegionField({ state, defaultRegion }: { state: FormState; defaultRegion: string }) {
  return (
    <Field label="Province / state" name="region" state={state}>
      <select
        id="region"
        name="region"
        required
        defaultValue={valueOf(state, 'region', defaultRegion)}
        className={`${inputClass} max-w-64`}
      >
        <RegionOptions />
      </select>
    </Field>
  );
}

export function ImportForm({ defaultRegion }: { defaultRegion: string }) {
  const [state, action] = useActionState<FormState, FormData>(importEventAction, {});
  // Most sources publish the race date (racetiming.ca's comes from its event list), so the
  // date field only appears when an import comes back asking for it.
  const askForDate =
    Boolean(state.fieldErrors?.eventDate) || valueOf(state, 'eventDate', '') !== '';
  return (
    <form
      action={action}
      className="max-w-2xl space-y-4 rounded-xl border border-zinc-200 bg-white p-4"
    >
      <FormMessage state={state} />
      <Field label="Results link" name="url" state={state}>
        <input
          id="url"
          name="url"
          type="url"
          required
          placeholder="https://zone4.ca/race/…/results"
          defaultValue={valueOf(state, 'url', '')}
          className={inputClass}
        />
      </Field>
      <RegionField state={state} defaultRegion={defaultRegion} />
      {askForDate && (
        <Field label="Race date" name="eventDate" state={state}>
          <input
            id="eventDate"
            name="eventDate"
            type="date"
            required
            defaultValue={valueOf(state, 'eventDate', '')}
            className={`${inputClass} max-w-48`}
          />
        </Field>
      )}
      <SubmitButton pendingText="Importing results…">Import results</SubmitButton>
    </form>
  );
}

/** Name, date, discipline and place: for an event made by hand or from an uploaded file. */
function EventFields({
  state,
  defaultRegion,
  nameRef,
}: {
  state: FormState;
  defaultRegion: string;
  nameRef?: RefObject<HTMLInputElement | null>;
}) {
  return (
    <>
      <Field label="Event name" name="name" state={state}>
        <input
          id="name"
          name="name"
          ref={nameRef}
          required
          defaultValue={valueOf(state, 'name', '')}
          className={inputClass}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" name="startsOn" state={state}>
          <input
            id="startsOn"
            name="startsOn"
            type="date"
            required
            defaultValue={valueOf(state, 'startsOn', '')}
            className={inputClass}
          />
        </Field>
        <Field label="Discipline" name="discipline" state={state}>
          <select
            id="discipline"
            name="discipline"
            required
            defaultValue={valueOf(state, 'discipline', '')}
            className={inputClass}
          >
            <option value="" disabled>
              Choose…
            </option>
            {DISCIPLINES.map((d) => (
              <option key={d} value={d}>
                {disciplineLabel(d)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Location" name="locationName" state={state}>
          <input
            id="locationName"
            name="locationName"
            defaultValue={valueOf(state, 'locationName', '')}
            className={inputClass}
          />
        </Field>
        <RegionField state={state} defaultRegion={defaultRegion} />
      </div>
    </>
  );
}

export function CustomEventForm({ defaultRegion }: { defaultRegion: string }) {
  const [state, action] = useActionState<FormState, FormData>(createEventAction, {});
  return (
    <form action={action} className="max-w-2xl space-y-4">
      <FormMessage state={state} />
      <EventFields state={state} defaultRegion={defaultRegion} />
      <SubmitButton>Create event</SubmitButton>
    </form>
  );
}

/** "H2i  XCMarathon 1.xlsx" → "H2i XCMarathon 1": a starting point for the event name. */
function nameFromFile(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_\s]+/g, ' ')
    .trim();
}

export function UploadResultsForm({ defaultRegion }: { defaultRegion: string }) {
  const [state, action] = useActionState<FormState, FormData>(uploadResultsAction, {});
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <form action={action} className="max-w-2xl space-y-4">
      <FormMessage state={state} />
      <Field label="Results file" name="file" state={state}>
        <input
          id="file"
          name="file"
          type="file"
          required
          accept=".xlsx,.csv,.txt,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && nameRef.current && !nameRef.current.value) {
              nameRef.current.value = nameFromFile(file.name);
            }
          }}
          className="block text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-100 file:px-3 file:py-2 file:font-semibold"
        />
      </Field>
      <p className="text-xs text-zinc-500">
        Excel (.xlsx) or CSV, up to 5 MB. It needs a Bib (or Plate) column and a Name column; lap
        columns (Lap 1, Lap 2, …) let your photos be matched to each lap.
      </p>
      <EventFields state={state} defaultRegion={defaultRegion} nameRef={nameRef} />
      <SubmitButton pendingText="Importing results…">Import results</SubmitButton>
    </form>
  );
}
