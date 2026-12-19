import { NextResponse } from 'next/server';
import { jsonError } from '@/lib/api';
import { purchasedOriginal } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { getMediaServices } from '@/lib/media-services';

/** A bought original: redirects to a short-lived signed URL that saves it as a file. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string; photoId: string }> },
) {
  const { token, photoId } = await params;
  const original = await purchasedOriginal(getDb(), token, photoId);
  if (!original) return jsonError('Download not found', 404);
  const url = await getMediaServices().uploads.presignGet(original.key, original.fileName);
  return NextResponse.redirect(url, {
    status: 302,
    headers: { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' },
  });
}
