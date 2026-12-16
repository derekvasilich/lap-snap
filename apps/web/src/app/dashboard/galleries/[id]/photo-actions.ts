'use server';
/** Gallery photo mutations. Each one re-checks the session; the data layer checks ownership. */
import { refresh } from 'next/cache';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { deletePhoto, removeTag, setGalleryPublished, tagPhotoByBib } from '@/lib/gallery-photos';
import { getMediaServices } from '@/lib/media-services';

export interface TagState {
  error?: string;
  ok?: string;
}

export async function tagPhotoAction(_prev: TagState, form: FormData): Promise<TagState> {
  const user = await requireUser();
  const photoId = String(form.get('photoId') ?? '');
  const result = await tagPhotoByBib(getDb(), user.id, photoId, String(form.get('bib') ?? ''));
  if (!result.ok) return { error: result.message };
  refresh();
  const { fullName, lapNumber } = result.value;
  return { ok: lapNumber ? `${fullName} · lap ${lapNumber}` : fullName };
}

export async function removeTagAction(tagId: string): Promise<void> {
  const user = await requireUser();
  if (await removeTag(getDb(), user.id, tagId)) refresh();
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

export interface PublishState {
  error?: string;
}

export async function publishAction(_prev: PublishState, form: FormData): Promise<PublishState> {
  const user = await requireUser();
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
