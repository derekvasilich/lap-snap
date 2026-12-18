'use client';
import { useActionState } from 'react';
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
import { disciplineLabel } from '@/lib/format';
import { MAX_PACKAGES, type PhotoPackage } from '@lapsnap/core';
import type { WaveOption } from '@/lib/photographer';
import { centsToDollars, DISCIPLINES, type FormState } from '@/lib/schemas';
import {
  createEventAction,
  createGalleryAction,
  importEventAction,
  updateGalleryAction,
} from '../actions';

export interface GalleryFormValues {
  title?: string | null;
  singlePriceCents: number;
  wholeRaceBundlePriceCents?: number | null;
  packages?: PhotoPackage[];
  hubVisibility?: boolean;
  crossPhotographerBundles?: boolean;
  accreditationConfirmed?: boolean;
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
                <span className="block text-sm font-semibold">{wave.label}</span>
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
  return (
    <form action={action} className="space-y-5 rounded-xl border border-zinc-200 bg-white p-6">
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

export function CustomEventForm({ defaultRegion }: { defaultRegion: string }) {
  const [state, action] = useActionState<FormState, FormData>(createEventAction, {});
  return (
    <form action={action} className="max-w-2xl space-y-4">
      <FormMessage state={state} />
      <Field label="Event name" name="name" state={state}>
        <input
          id="name"
          name="name"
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
      <SubmitButton>Create event</SubmitButton>
    </form>
  );
}
