import { jsonError } from '@/lib/api';
import { UploadError } from '@/lib/uploads';

export function uploadErrorResponse(err: unknown): Response {
  if (err instanceof UploadError) return jsonError(err.message, err.status);
  console.error('upload failed', err);
  return jsonError('Upload failed. Please try again.', 500);
}
