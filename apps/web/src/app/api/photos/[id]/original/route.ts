import { NextResponse } from 'next/server';
import { jsonError } from '@/lib/api';
import { getCurrentUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { ownedOriginalKey } from '@/lib/gallery-photos';
import { getMediaServices } from '@/lib/media-services';

/**
 * The full-size original, for the photographer reviewing tags (thumbnails are too small to read
 * a plate, and previews carry the watermark). Owner only: redirects to a short-lived signed URL
 * on the private originals bucket.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return jsonError('Please sign in again', 401);
  const { id } = await params;
  const key = await ownedOriginalKey(getDb(), user.id, id);
  if (!key) return jsonError('Photo not found', 404);
  const url = await getMediaServices().uploads.presignGet(key);
  return NextResponse.redirect(url, {
    status: 302,
    headers: { 'cache-control': 'private, no-store' },
  });
}
