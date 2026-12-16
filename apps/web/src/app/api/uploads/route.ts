import { NextResponse } from 'next/server';
import { jsonPost } from '@/lib/api';
import { getDb } from '@/lib/db';
import { getMediaServices } from '@/lib/media-services';
import { startUpload, startUploadSchema } from '@/lib/uploads';
import { uploadErrorResponse } from './errors';

/** Start an upload: duplicate check, then presigned part URLs. */
export const POST = jsonPost(startUploadSchema, async (user, input) => {
  try {
    const result = await startUpload(getDb(), getMediaServices().uploads, user.id, input);
    return NextResponse.json(result);
  } catch (err) {
    return uploadErrorResponse(err);
  }
});
