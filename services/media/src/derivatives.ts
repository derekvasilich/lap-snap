/**
 * Watermarked preview (what buyers browse) and thumbnail. Orientation is applied, all metadata
 * (including GPS) is stripped, and the original is never modified.
 */
import sharp from 'sharp';

export const PREVIEW_LONG_EDGE = 1600;
export const THUMB_LONG_EDGE = 480;

export interface Derivatives {
  preview: Buffer;
  thumb: Buffer;
  /** Original dimensions after orientation. */
  width: number;
  height: number;
}

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Diagonal, repeated text sized to the image: hard to crop out, still lets racers judge the shot. */
export function watermarkSvg(width: number, height: number, label: string): Buffer {
  const size = Math.max(10, Math.round(Math.max(width, height) / 22));
  const text = escapeXml(label);
  const step = Math.round(size * Math.max(label.length, 4) * 0.7 + size * 3);
  const rows: string[] = [];
  for (let y = -height; y < height * 2; y += size * 4) {
    for (let x = -width; x < width * 2; x += step)
      rows.push(`<text x="${x}" y="${y}">${text}</text>`);
  }
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<g transform="rotate(-30 ${width / 2} ${height / 2})" font-family="Helvetica, Arial, sans-serif" ` +
      `font-weight="700" font-size="${size}" fill="#ffffff" fill-opacity="0.3" ` +
      `stroke="#000000" stroke-opacity="0.15" stroke-width="${Math.max(1, size / 30)}">` +
      rows.join('') +
      `</g></svg>`,
  );
}

async function resizeAndMark(image: Uint8Array, longEdge: number, label: string, quality: number) {
  const { data, info } = await sharp(image)
    .rotate()
    .resize({ width: longEdge, height: longEdge, fit: 'inside', withoutEnlargement: true })
    .toBuffer({ resolveWithObject: true });
  return sharp(data)
    .composite([{ input: watermarkSvg(info.width, info.height, label) }])
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

export async function makeDerivatives(image: Uint8Array, watermark: string): Promise<Derivatives> {
  // Fails fast on anything that isn't a readable image.
  const { info } = await sharp(image, { failOn: 'error' })
    .rotate()
    .toBuffer({ resolveWithObject: true });
  const [preview, thumb] = await Promise.all([
    resizeAndMark(image, PREVIEW_LONG_EDGE, watermark, 78),
    resizeAndMark(image, THUMB_LONG_EDGE, watermark, 72),
  ]);
  return { preview, thumb, width: info.width, height: info.height };
}
