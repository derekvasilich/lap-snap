/** Public URL for a derivative (preview / thumbnail) served by the CDN, or null if not ready. */
export function mediaUrl(key: string | null | undefined): string | null {
  const base = process.env.NEXT_PUBLIC_MEDIA_BASE_URL;
  return key && base ? `${base.replace(/\/$/, '')}/${key}` : null;
}
