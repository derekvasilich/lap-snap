'use server';
/**
 * Dashboard mutations. Server actions are public endpoints: every action re-checks the session
 * and only acts on the signed-in photographer's own data.
 */
import { join } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { ImporterError } from '@lapsnap/core';
import {
  createSafeFetch,
  fileRawPayloadStore,
  importResults,
  importResultsFile,
  MAX_RESULTS_FILE_BYTES,
  s3RawPayloadStore,
} from '@lapsnap/ingest';
import { requireUser } from '@/lib/auth/session';
import { requireAgreedPhotographer } from '@/lib/require-photographer';
import { getDb } from '@/lib/db';
import { kitMatchingStatus, unprintedPhotoIds } from '@/lib/kit-matching';
import { getMediaServices } from '@/lib/media-services';
import { createCustomEvent, createGallery, saveProfile, updateGallery } from '@/lib/photographer';
import {
  customEventSchema,
  fieldErrors,
  formToObject,
  GALLERY_ARRAYS,
  gallerySchema,
  importSchema,
  profileSchema,
  rejected,
  type FormState,
} from '@/lib/schemas';

async function requirePhotographer() {
  return (await requireAgreedPhotographer()).user;
}

export async function saveProfileAction(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser('/dashboard/profile');
  const parsed = profileSchema.safeParse(formToObject(form, ['disciplines']));
  if (!parsed.success) return rejected(form, parsed.error, ['disciplines']);
  const result = await saveProfile(getDb(), user.id, parsed.data);
  if (!result.ok) return rejected(form, { [result.field]: result.message }, ['disciplines']);
  if (form.get('isNew')) redirect('/dashboard');
  refresh();
  return { ok: 'Profile saved' };
}

export async function createGalleryAction(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requirePhotographer();
  const eventSlug = String(form.get('eventSlug') ?? '');
  const parsed = gallerySchema.safeParse(formToObject(form, GALLERY_ARRAYS));
  if (!parsed.success) return rejected(form, parsed.error, GALLERY_ARRAYS);
  const result = await createGallery(getDb(), user.id, eventSlug, parsed.data);
  if (!result.ok) return rejected(form, { [result.field]: result.message }, GALLERY_ARRAYS);
  redirect(`/dashboard/galleries/${result.value}`);
}

export async function updateGalleryAction(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requirePhotographer();
  const galleryId = String(form.get('galleryId') ?? '');
  const parsed = gallerySchema.safeParse(formToObject(form, GALLERY_ARRAYS));
  if (!parsed.success) return rejected(form, parsed.error, GALLERY_ARRAYS);
  const result = await updateGallery(getDb(), user.id, galleryId, parsed.data);
  if (!result.ok) return rejected(form, { [result.field]: result.message }, GALLERY_ARRAYS);
  await applyKitMatching(galleryId);
  refresh();
  return { ok: 'Settings saved' };
}

/**
 * Waves or the kit matching setting may have changed. A solve applies it (and deletes every
 * fingerprint if it's now off); if it's on, riders read while it was off get fingerprinted.
 */
async function applyKitMatching(galleryId: string) {
  const db = getDb();
  const { tagging } = getMediaServices();
  try {
    if ((await kitMatchingStatus(db, galleryId)).on) {
      const unprinted = await unprintedPhotoIds(db, galleryId);
      if (unprinted.length) await tagging.fingerprintPhotos(unprinted);
    }
    await tagging.requestSolve(galleryId);
  } catch (err) {
    console.error('applying kit matching failed', galleryId, err);
  }
}

export async function createEventAction(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requirePhotographer();
  const parsed = customEventSchema.safeParse(formToObject(form));
  if (!parsed.success) return rejected(form, parsed.error);
  const slug = await createCustomEvent(getDb(), user.id, parsed.data);
  redirect(`/dashboard/galleries/new?event=${encodeURIComponent(slug)}`);
}

function rawPayloadStore() {
  const bucket = process.env.RAW_PAYLOAD_BUCKET;
  return bucket
    ? s3RawPayloadStore(new S3Client({}), bucket)
    : fileRawPayloadStore(join(process.cwd(), '.data'));
}

/** Import results from a link (Zone4, racetiming.ca, Timer Al, CrossMgr), then pick the event. */
export async function importEventAction(_prev: FormState, form: FormData): Promise<FormState> {
  await requirePhotographer();
  const parsed = importSchema.safeParse(formToObject(form));
  if (!parsed.success) return rejected(form, parsed.error);
  let eventSlug: string;
  try {
    const summaries = await importResults(
      { db: getDb(), fetchImpl: createSafeFetch(), storeRawPayload: rawPayloadStore() },
      {
        url: parsed.data.url,
        overrides: {
          region: parsed.data.region,
          ...(parsed.data.eventDate && { eventDate: parsed.data.eventDate }),
        },
      },
    );
    if (summaries.length === 0) {
      return { error: 'No races found at that link', values: formToObject(form) };
    }
    eventSlug = summaries[0]!.eventSlug;
  } catch (err) {
    if (err instanceof ImporterError) {
      const needsDate = /no event date/.test(err.message);
      return needsDate
        ? rejected(form, { eventDate: "We couldn't find this race's date: please pick it" })
        : { error: err.message, values: formToObject(form) };
    }
    console.error('Results import failed', err);
    return {
      error: "Couldn't import those results. Check the link and try again.",
      values: formToObject(form),
    };
  }
  redirect(`/dashboard/galleries/new?event=${encodeURIComponent(eventSlug)}`);
}

/**
 * Import results from a file the photographer downloaded (Webscorer, another timer's export or a
 * CSV), with the event details the file doesn't carry. Then pick the event.
 */
export async function uploadResultsAction(_prev: FormState, form: FormData): Promise<FormState> {
  await requirePhotographer();
  const parsed = customEventSchema.safeParse(formToObject(form));
  const file = form.get('file');
  const errors: Record<string, string> = parsed.success
    ? {}
    : { ...fieldErrors(parsed.error).fieldErrors };
  if (!(file instanceof File) || file.size === 0) errors.file = 'Choose the results file';
  else if (file.size > MAX_RESULTS_FILE_BYTES) errors.file = 'That file is too big (5 MB at most)';
  if (!parsed.success || !(file instanceof File) || errors.file) return rejected(form, errors);
  let eventSlug: string;
  try {
    const summary = await importResultsFile(
      { db: getDb(), storeRawPayload: rawPayloadStore() },
      {
        fileName: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
        event: {
          name: parsed.data.name,
          date: parsed.data.startsOn,
          locationName: parsed.data.locationName,
          discipline: parsed.data.discipline,
        },
        overrides: { region: parsed.data.region },
      },
    );
    eventSlug = summary.eventSlug;
  } catch (err) {
    if (err instanceof ImporterError) return rejected(form, { file: err.message });
    console.error('Results file import failed', err);
    return {
      error: "Couldn't import that file. Check it's the results download and try again.",
      values: formToObject(form),
    };
  }
  redirect(`/dashboard/galleries/new?event=${encodeURIComponent(eventSlug)}`);
}
