import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import sharp from 'sharp';
import { jsonError } from '@/lib/api';
import { purchasedOriginal } from '@/lib/checkout';
import { getShareCard } from '@/lib/data';
import { getDb } from '@/lib/db';
import { mediaUrl } from '@/lib/media';
import { getMediaServices } from '@/lib/media-services';
import { CARD_SIZES, cropAround, shareFormat, shareText } from '@/lib/share-card';
import { appUrl } from '@/lib/stripe';

const INK = '#111418';
const BRAND = '#e4002b';

let fonts: Promise<{ name: string; data: Buffer; weight: 500 | 700 | 900 }[]> | undefined;
function loadFonts() {
  const file = (weight: number) =>
    readFile(join(process.cwd(), 'assets/fonts', `inter-latin-${weight}-normal.woff`));
  return (fonts ??= Promise.all(
    ([500, 700, 900] as const).map(async (weight) => ({
      name: 'Inter',
      data: await file(weight),
      weight,
    })),
  ));
}

async function fetchImage(url: string): Promise<Buffer | null> {
  const res = await fetch(url);
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

/**
 * A share card for one rider in one photo: `?race=&bib=&format=story|post`. With `&token=` (a
 * download link) for a paid order that includes the photo, the card uses the clean original;
 * otherwise the watermarked preview. `&download=1` saves it as a file.
 */
export async function GET(request: Request, { params }: { params: Promise<{ photoId: string }> }) {
  const { photoId } = await params;
  const query = new URL(request.url).searchParams;
  const db = getDb();
  const card = await getShareCard(db, photoId, query.get('race') ?? '', query.get('bib') ?? '');
  if (!card) return jsonError('Photo not found', 404);

  const token = query.get('token');
  const original = token ? await purchasedOriginal(db, token, photoId) : null;
  const sourceUrl = original
    ? await getMediaServices().uploads.presignGet(original.key)
    : mediaUrl(card.previewKey);
  const source = sourceUrl ? await fetchImage(sourceUrl) : null;
  if (!source) return jsonError('Photo not ready', 404);

  const format = shareFormat(query.get('format'));
  const size = CARD_SIZES[format];
  const meta = await sharp(source).metadata();
  const turned = (meta.orientation ?? 1) >= 5;
  const image = {
    width: (turned ? meta.height : meta.width) ?? 0,
    height: (turned ? meta.width : meta.height) ?? 0,
  };
  const crop = cropAround(image, card.bbox, size.width / size.photoHeight, size.photoHeight);
  const photo = await sharp(source)
    .rotate()
    .extract(crop)
    .resize(size.width, size.photoHeight, { fit: 'cover' })
    .jpeg({ quality: 88 })
    .toBuffer();

  const text = shareText(card);
  const site = new URL(appUrl()).host;
  const story = format === 'story';
  const png = await new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: INK,
        color: 'white',
        fontFamily: 'Inter',
      }}
    >
      <img
        src={`data:image/jpeg;base64,${photo.toString('base64')}`}
        width={size.width}
        height={size.photoHeight}
        alt=""
      />
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: story ? '56px 64px 64px' : '36px 56px 40px',
          borderTop: `12px solid ${BRAND}`,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: story ? 104 : 80, fontWeight: 900, lineHeight: 1 }}>
            {text.headline}
          </div>
          <div style={{ fontSize: story ? 48 : 40, fontWeight: 700, marginTop: story ? 28 : 18 }}>
            {text.rider}
          </div>
          <div
            style={{ fontSize: story ? 36 : 30, fontWeight: 500, color: '#d4d4d8', marginTop: 10 }}
          >
            {text.race}
          </div>
          <div
            style={{ fontSize: story ? 32 : 28, fontWeight: 500, color: '#a1a1aa', marginTop: 8 }}
          >
            {text.detail}
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            fontSize: story ? 30 : 26,
            fontWeight: 500,
            color: '#d4d4d8',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div>{text.credit}</div>
            {!original && (
              <div style={{ color: '#a1a1aa', marginTop: 6 }}>{`Get this photo at ${site}`}</div>
            )}
          </div>
          <div style={{ display: 'flex', fontSize: story ? 48 : 40, fontWeight: 900 }}>
            <span>Lap</span>
            <span style={{ color: BRAND }}>Snap</span>
          </div>
        </div>
      </div>
    </div>,
    { width: size.width, height: size.height, fonts: await loadFonts() },
  ).arrayBuffer();
  const jpeg = await sharp(Buffer.from(png)).jpeg({ quality: 90, mozjpeg: true }).toBuffer();

  const name = `lapsnap-${card.eventSlug}-${card.bib}-${format}.jpg`;
  return new Response(new Uint8Array(jpeg), {
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': original ? 'private, max-age=3600' : 'public, max-age=3600',
      ...(query.has('download') && { 'content-disposition': `attachment; filename="${name}"` }),
    },
  });
}
