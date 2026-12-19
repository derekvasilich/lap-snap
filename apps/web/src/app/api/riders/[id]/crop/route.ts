import sharp from 'sharp';
import { jsonError } from '@/lib/api';
import { getCurrentUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { mediaUrl } from '@/lib/media';
import { getMediaServices } from '@/lib/media-services';
import { paddedCrop, type Box } from '@/lib/tag-hints';
import { ownedRiderCrop } from '@/lib/tag-hints-db';
import { publicRiderCrop } from '@/lib/unnamed-riders';

/** Output heights: the strip, and the side-by-side compare view. */
const HEIGHTS = { s: 280, l: 960 } as const;

async function fetchImage(url: string | null): Promise<Buffer | null> {
  if (!url) return null;
  const res = await fetch(url);
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

/**
 * One detected rider, cropped: `?size=s|l`, `&part=plate` for the plate close-up.
 * - The photographer gets the clean original (a watermark would hide the socks and gloves
 *   being compared, or the plate being checked).
 * - Anyone else gets the watermarked preview, and only from a published gallery ("Is this
 *   you?" on a Race Story).
 * A rider's box never changes, so the browser keeps the crop for a day.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const db = getDb();
  const user = await getCurrentUser();
  const owned = user ? await ownedRiderCrop(db, user.id, id) : null;
  let source: Buffer | null;
  let box: Box;
  let pad = 0.08;
  if (owned) {
    const plate = query.get('part') === 'plate' ? owned.plates[0] : undefined;
    box = plate ?? owned.bbox;
    if (plate) pad = 0.3; // some of the jersey around the plate, to see whose it is
    source = await fetchImage(await getMediaServices().uploads.presignGet(owned.originalKey));
  } else {
    const shared = await publicRiderCrop(db, id);
    if (!shared) return jsonError('Rider not found', 404);
    box = shared.bbox;
    source = await fetchImage(mediaUrl(shared.previewKey));
  }
  if (!source) return jsonError('Photo not found', 404);

  const meta = await sharp(source).metadata();
  const turned = (meta.orientation ?? 1) >= 5;
  const image = {
    width: (turned ? meta.height : meta.width) ?? 0,
    height: (turned ? meta.width : meta.height) ?? 0,
  };
  const height = query.get('size') === 'l' ? HEIGHTS.l : HEIGHTS.s;
  const jpeg = await sharp(source)
    .rotate()
    .extract(paddedCrop(image, box, pad))
    .resize({ height, withoutEnlargement: true })
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer();
  return new Response(new Uint8Array(jpeg), {
    // Private: the same address gives the owner the original and everyone else the preview.
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': 'private, max-age=86400',
      vary: 'cookie',
    },
  });
}
