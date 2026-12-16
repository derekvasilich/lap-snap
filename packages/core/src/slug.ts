/**
 * URL slugs: "2025 Hardwood 'Cross O-Cup p/b Trek" → "2025-hardwood-cross-o-cup-p-b-trek".
 * Accents are stripped; result is lowercase a-z, 0-9 and single hyphens, max 80 chars.
 */
export function slugify(text: string, maxLength = 80): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
  return slug || 'untitled';
}

/** First slug not in `taken`: "name", then "name-2", "name-3", … */
export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}
