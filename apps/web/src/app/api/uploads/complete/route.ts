import { NextResponse } from 'next/server';
import { jsonPost } from '@/lib/api';
import { getDb } from '@/lib/db';
import { getMediaServices } from '@/lib/media-services';
import { completeUpload, completeUploadSchema } from '@/lib/uploads';
import { uploadErrorResponse } from '../errors';

/** Finish an upload, record the photo and queue it for processing. */
export const POST = jsonPost(completeUploadSchema, async (user, input) => {
  const { uploads, queue } = getMediaServices();
  let result;
  try {
    result = await completeUpload(getDb(), uploads, user.id, input);
  } catch (err) {
    return uploadErrorResponse(err);
  }
  if (!result.duplicate) {
    try {
      await queue.enqueue([result.photoId]);
    } catch (err) {
      // The photo is safely stored and stays "uploaded"; processing can be retried.
      console.error('queueing photo failed', result.photoId, err);
    }
  }
  return NextResponse.json(result);
});
