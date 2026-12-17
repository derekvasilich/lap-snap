'use client';
import { useActionState } from 'react';
import { Checkbox, Field, FormMessage, inputClass, SubmitButton, valueOf } from '@/components/form';
import { disciplineLabel } from '@/lib/format';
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
  hubVisibility?: boolean;
  crossPhotographerBundles?: boolean;
  accreditationConfirmed?: boolean;
}

/** Create (with eventSlug) or edit (with galleryId) a gallery's settings. */
export function GalleryForm({
  eventSlug,
  galleryId,
  accreditation,
  defaults,
}: {
  eventSlug?: string;
  galleryId?: string;
  accreditation: { required: boolean; url: string | null };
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
        hint="e.g. The run-up, lap 2"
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

export function ImportForm() {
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

export function CustomEventForm() {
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
        <Field label="Province / state" name="region" state={state}>
          <input
            id="region"
            name="region"
            defaultValue={valueOf(state, 'region', '')}
            className={inputClass}
          />
        </Field>
      </div>
      <SubmitButton>Create event</SubmitButton>
    </form>
  );
}
