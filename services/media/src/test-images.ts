/** Synthetic JPEGs (optionally with camera EXIF) for tests. */
import sharp from 'sharp';

export async function testJpeg(
  opts: { width?: number; height?: number; exif?: Record<string, Record<string, string>> } = {},
) {
  const image = sharp({
    create: {
      width: opts.width ?? 3000,
      height: opts.height ?? 2000,
      channels: 3,
      background: '#6b8',
    },
  }).jpeg();
  return (opts.exif ? image.withExif(opts.exif) : image).toBuffer();
}
