import { jsonError } from '@/lib/api';
import { purchasedOriginals } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { getMediaServices } from '@/lib/media-services';

/**
 * Long enough to zip a big order on a slow connection: the buyer's browser fetches the
 * photos one after another, and a signed URL must still be valid when its turn comes.
 */
const ZIP_URL_TTL_S = 60 * 60;

/**
 * "Download all": signed URLs for every original in the order. The buyer's browser fetches
 * them straight from S3 and zips them as they arrive, so nothing is zipped or stored here.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const originals = await purchasedOriginals(getDb(), token);
  if (!originals) return jsonError('Download not found', 404);
  const uploads = getMediaServices().uploads;
  const files = await Promise.all(
    originals.map(async (file) => ({
      name: file.fileName,
      url: await uploads.presignGet(file.key, undefined, ZIP_URL_TTL_S),
      lastModified: file.capturedAt?.toISOString() ?? null,
    })),
  );
  return Response.json(
    { files },
    { headers: { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' } },
  );
}
