'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import {
  checkedOf,
  Field,
  FormMessage,
  inputClass,
  SubmitButton,
  valueOf,
} from '@/components/form';
import { disciplineLabel } from '@/lib/format';
import { centsToDollars, DISCIPLINES, type FormState } from '@/lib/schemas';
import { saveProfileAction } from '../actions';

export interface ProfileFormValues {
  displayName: string;
  slug: string;
  bio: string | null;
  homeRegion: string | null;
  disciplines: string[];
  instagramUrl: string | null;
  websiteUrl: string | null;
  defaultSinglePriceCents: number | null;
}

export function ProfileForm({
  profile,
  suggestedName,
}: {
  profile: ProfileFormValues | null;
  suggestedName: string;
}) {
  const [state, action] = useActionState<FormState, FormData>(saveProfileAction, {});
  return (
    <form action={action} className="space-y-5 rounded-xl border border-zinc-200 bg-white p-6">
      <FormMessage state={state} />
      {!profile && <input type="hidden" name="isNew" value="1" />}
      <Field label="Name" name="displayName" state={state}>
        <input
          id="displayName"
          name="displayName"
          required
          defaultValue={valueOf(state, 'displayName', profile?.displayName ?? suggestedName)}
          className={inputClass}
        />
      </Field>
      <Field
        label="Page address"
        name="slug"
        state={state}
        hint="lapsnap.ca/p/your-name: lowercase letters, numbers and hyphens"
      >
        <div className="flex items-center gap-1">
          <span className="text-zinc-500">/p/</span>
          <input
            id="slug"
            name="slug"
            required
            defaultValue={valueOf(state, 'slug', profile?.slug)}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            className={inputClass}
          />
        </div>
      </Field>
      <Field label="About you" name="bio" state={state}>
        <textarea
          id="bio"
          name="bio"
          rows={3}
          maxLength={1000}
          defaultValue={valueOf(state, 'bio', profile?.bio)}
          className={inputClass}
        />
      </Field>
      <Field label="Home region" name="homeRegion" state={state} hint="e.g. Ontario">
        <input
          id="homeRegion"
          name="homeRegion"
          defaultValue={valueOf(state, 'homeRegion', profile?.homeRegion)}
          className={inputClass}
        />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">What you shoot</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {DISCIPLINES.map((d) => (
            <label key={d} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="disciplines"
                value={d}
                defaultChecked={checkedOf(
                  state,
                  'disciplines',
                  profile?.disciplines.includes(d),
                  d,
                )}
                className="h-4 w-4 accent-brand"
              />
              {disciplineLabel(d)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Instagram" name="instagramUrl" state={state}>
          <input
            id="instagramUrl"
            name="instagramUrl"
            type="url"
            placeholder="https://instagram.com/…"
            defaultValue={valueOf(state, 'instagramUrl', profile?.instagramUrl)}
            className={inputClass}
          />
        </Field>
        <Field label="Website" name="websiteUrl" state={state}>
          <input
            id="websiteUrl"
            name="websiteUrl"
            type="url"
            placeholder="https://…"
            defaultValue={valueOf(state, 'websiteUrl', profile?.websiteUrl)}
            className={inputClass}
          />
        </Field>
      </div>
      <Field
        label="Default photo price (CAD)"
        name="defaultSinglePrice"
        state={state}
        hint="You keep the full price: LapSnap's fee is added at checkout."
      >
        <input
          id="defaultSinglePrice"
          name="defaultSinglePrice"
          inputMode="decimal"
          placeholder="12.00"
          defaultValue={valueOf(
            state,
            'defaultSinglePrice',
            centsToDollars(profile?.defaultSinglePriceCents),
          )}
          className={`${inputClass} max-w-32`}
        />
      </Field>
      <SubmitButton>{profile ? 'Save profile' : 'Create profile'}</SubmitButton>
      {!profile && (
        <p className="text-xs text-zinc-500">
          By creating a profile you agree to the{' '}
          <Link href="/terms/photographers" target="_blank" className="underline hover:text-ink">
            photographer terms
          </Link>
          .
        </p>
      )}
    </form>
  );
}
