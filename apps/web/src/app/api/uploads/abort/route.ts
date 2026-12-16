import { NextResponse } from 'next/server';
import { jsonPost } from '@/lib/api';
import { getDb } from '@/lib/db';
import { getMediaServices } from '@/lib/media-services';
import { abortUpload, abortUploadSchema } from '@/lib/uploads';
import { uploadErrorResponse } from '../errors';

/** Cancel an unfinished upload so its parts don't linger in S3. */
export const POST = jsonPost(abortUploadSchema, async (user, input) => {
  try {
    await abortUpload(getDb(), getMediaServices().uploads, user.id, input);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return uploadErrorResponse(err);
  }
});
