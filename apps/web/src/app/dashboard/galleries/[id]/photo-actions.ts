'use server';
/** Gallery photo mutations. Each one re-checks the session; the data layer checks ownership. */
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth/session';
import { requireAgreedPhotographer } from '@/lib/require-photographer';
import { getDb } from '@/lib/db';
import {
  clearGalleryCover,
  confirmTag,
  confirmTags,
  deleteGallery,
  deletePhoto,
  rejectSuggestion,
  removeTag,
  setClockOverride,
  setRiderSkipped,
  setGalleryCover,
  setGalleryPublished,
  tagPhotoByBib,
} from '@/lib/gallery-photos';
import { getMediaServices } from '@/lib/media-services';
import { parseClockOffset } from '@/lib/schemas';
import type { StripFigure } from '@/lib/tag-hints';
import { figureHints } from '@/lib/tag-hints-db';

/** The photographer's tags are evidence for the clock solver: re-solve after every change. */
async function resolveGallery(galleryId: string | null) {
  if (!galleryId) return;
  try {
    await getMediaServices().tagging.requestSolve(galleryId);
  } catch (err) {
    console.error('requesting a gallery solve failed', galleryId, err);
  }
}

export interface TagState {
  error?: string;
  ok?: string;
}

export async function tagPhotoAction(_prev: TagState, form: FormData): Promise<TagState> {
  const user = await requireUser();
  const photoId = String(form.get('photoId') ?? '');
  const result = await tagPhotoByBib(
    getDb(),
    user.id,
    photoId,
    String(form.get('bib') ?? ''),
    String(form.get('participantId') ?? '') || undefined,
    String(form.get('detectedRiderId') ?? '') || undefined,
  );
  if (!result.ok) return { error: result.message };
  await resolveGallery(result.value.galleryId);
  refresh();
  const { fullName, lapNumber } = result.value;
  return { ok: lapNumber ? `${fullName} · lap ${lapNumber}` : fullName };
}

/** The "Could be" strip for every photo in a gallery (grid badges, the filter, the viewer). */
export async function galleryHintsAction(
  galleryId: string,
): Promise<Record<string, StripFigure[]>> {
  const user = await requireUser();
  return Object.fromEntries(await figureHints(getDb(), user.id, { galleryId }));
}

/** The "Could be" strip for one photo, fresh after tagging it. */
export async function photoHintsAction(photoId: string): Promise<StripFigure[]> {
  const user = await requireUser();
  return (await figureHints(getDb(), user.id, { photoId })).get(photoId) ?? [];
}

/** Yes, it's them: tag a "Could be" rider on that box in the photo. */
export async function tagFigureAction(
  photoId: string,
  participantId: string,
  bib: string,
  detectedRiderId: string,
): Promise<TagState> {
  const user = await requireUser();
  const result = await tagPhotoByBib(
    getDb(),
    user.id,
    photoId,
    bib,
    participantId,
    detectedRiderId,
  );
  if (!result.ok) return { error: result.message };
  await resolveGallery(result.value.galleryId);
  refresh();
  return { ok: result.value.fullName };
}

/** "Not racing here" (or undo it): a rider in the photo not to tag. */
export async function skipRiderAction(riderId: string, skipped: boolean): Promise<void> {
  const user = await requireUser();
  const galleryId = await setRiderSkipped(getDb(), user.id, riderId, skipped);
  if (!galleryId) return;
  await resolveGallery(galleryId);
  refresh();
}

/** Not them: don't suggest this rider for this photo again. */
export async function rejectSuggestionAction(
  photoId: string,
  participantId: string,
): Promise<void> {
  const user = await requireUser();
  const galleryId = await rejectSuggestion(getDb(), user.id, photoId, participantId);
  if (galleryId) refresh();
}

export async function removeTagAction(tagId: string): Promise<void> {
  const user = await requireUser();
  const galleryId = await removeTag(getDb(), user.id, tagId);
  await resolveGallery(galleryId);
  refresh(); // even when the tag is gone: a page holding a stale id gets the current tags
}

export async function confirmTagAction(tagId: string): Promise<void> {
  const user = await requireUser();
  const galleryId = await confirmTag(getDb(), user.id, tagId);
  await resolveGallery(galleryId);
  refresh();
}

/** Confirm tags in one go: a photo's (⌘/Ctrl+Enter in the viewer), or "All look right". */
export async function confirmTagsAction(tagIds: string[]): Promise<void> {
  const user = await requireUser();
  const galleries = await confirmTags(getDb(), user.id, tagIds);
  for (const galleryId of galleries) await resolveGallery(galleryId);
  refresh();
}

export interface ClockState {
  error?: string;
  ok?: string;
}

export async function clockOverrideAction(_prev: ClockState, form: FormData): Promise<ClockState> {
  const user = await requireUser();
  const galleryId = String(form.get('galleryId') ?? '');
  const camera = String(form.get('camera') ?? '');
  // Not named "reset": a control named that shadows form.reset(), which React calls.
  const reset = form.get('mode') === 'auto';
  const offsetMs = reset
    ? null
    : parseClockOffset(String(form.get('direction') ?? ''), String(form.get('amount') ?? ''));
  if (!reset && offsetMs === null)
    return { error: 'Enter how far off the clock was, e.g. 1:00:00' };
  if (!(await setClockOverride(getDb(), user.id, galleryId, camera, offsetMs))) {
    return { error: 'Camera not found' };
  }
  await resolveGallery(galleryId);
  refresh();
  return { ok: reset ? 'Back to automatic' : 'Saved: photos are being re-placed' };
}

export async function deletePhotoAction(photoId: string): Promise<void> {
  const user = await requireUser();
  const removed = await deletePhoto(getDb(), user.id, photoId);
  if (!removed) return;
  const { uploads, derivatives } = getMediaServices();
  await Promise.all([
    removed.original ? uploads.remove([removed.original]) : undefined,
    derivatives.remove(removed.derivatives),
  ]);
  refresh();
}

/** Delete the whole gallery (buyers keep what they bought), then back to the dashboard. */
export async function deleteGalleryAction(galleryId: string): Promise<void> {
  const user = await requireUser();
  const removed = await deleteGallery(getDb(), user.id, galleryId);
  if (removed) {
    const { uploads, derivatives } = getMediaServices();
    await Promise.all([uploads.remove(removed.originals), derivatives.remove(removed.derivatives)]);
  }
  redirect('/dashboard');
}

export interface PublishState {
  error?: string;
}

export async function publishAction(_prev: PublishState, form: FormData): Promise<PublishState> {
  const { user } = await requireAgreedPhotographer();
  const galleryId = String(form.get('galleryId') ?? '');
  const result = await setGalleryPublished(
    getDb(),
    user.id,
    galleryId,
    form.get('publish') === 'true',
  );
  if (!result.ok) return { error: result.message };
  refresh();
  return {};
}

export async function setCoverAction(photoId: string): Promise<void> {
  const user = await requireUser();
  await setGalleryCover(getDb(), user.id, photoId);
  refresh();
}

export async function clearCoverAction(galleryId: string): Promise<void> {
  const user = await requireUser();
  await clearGalleryCover(getDb(), user.id, galleryId);
  refresh();
}
