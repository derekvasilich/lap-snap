/**
 * "Request removal" on a photo page: anyone can ask for a published photo to come down (it's
 * them and they'd rather it wasn't up, it's inappropriate, it's their copyright). Requests are
 * handled by hand for now: saved here, and emailed to support.
 */
import { and, eq } from 'drizzle-orm';
import {
  events,
  galleries,
  photographerProfiles,
  photos,
  takedownRequests,
  type AnyDatabase,
} from '@lapsnap/db';

import { REMOVAL_REASONS, type RemovalReason } from './removal-reasons';
import { enumEq, enumNe } from './db-enums';

export interface RemovalRequest {
  photoId: string;
  email: string;
  reason: RemovalReason;
  details: string | null;
}

/** Saves the request; null if the photo isn't public. Returns what support needs to act. */
export async function requestRemoval(db: AnyDatabase, request: RemovalRequest) {
  if (!/^[0-9a-f-]{36}$/i.test(request.photoId)) return null;
  const [photo] = await db
    .select({
      eventName: events.name,
      photographerName: photographerProfiles.displayName,
    })
    .from(photos)
    .innerJoin(galleries, eq(galleries.id, photos.galleryId))
    .innerJoin(events, eq(events.id, galleries.eventId))
    .innerJoin(photographerProfiles, eq(photographerProfiles.userId, galleries.photographerId))
    .where(
      and(
        eq(photos.id, request.photoId),
        enumEq(galleries.state, 'published', 'gallery_state'),
        enumNe(photos.status, 'deleted', 'photo_status'),
      ),
    );
  if (!photo) return null;
  const reason = REMOVAL_REASONS[request.reason];
  const [saved] = await db
    .insert(takedownRequests)
    .values({
      photoId: request.photoId,
      requesterEmail: request.email.trim().toLowerCase(),
      reason: request.details ? `${reason}: ${request.details}` : reason,
    })
    .returning({ id: takedownRequests.id });
  return { id: saved!.id, reason, ...photo };
}
