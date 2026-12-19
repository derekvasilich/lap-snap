/** Form validation for the photographer dashboard. */
import { checkPackages, MAX_PACKAGES, regionByKey, type PhotoPackage } from '@lapsnap/core';
import { z } from 'zod';

export const DISCIPLINES = [
  'cx',
  'xc_mtb',
  'xcc_mtb',
  'enduro',
  'dh',
  'crit',
  'road',
  'gravel',
  'track',
  'other',
] as const;

const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'auth',
  'dashboard',
  'events',
  'help',
  'lapsnap',
  'login',
  'logout',
  'new',
  'photos',
  'search',
  'settings',
  'support',
]);

/** "12", "12.5", "$12.50" → 1250. Null for blank. Throws on anything else. */
export function parseDollars(input: string | null | undefined): number | null {
  const text = (input ?? '').trim().replace(/^\$/, '');
  if (!text) return null;
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text)) throw new Error('Enter a price like 12 or 12.50');
  const [dollars, cents = ''] = text.split('.');
  return Number(dollars) * 100 + Number(cents.padEnd(2, '0'));
}

/** 1250 → "12.50" for form inputs. */
export function centsToDollars(cents: number | null | undefined): string {
  return cents == null ? '' : (cents / 100).toFixed(2);
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || null);

const httpsUrl = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || null)
  .refine((v) => v === null || /^https:\/\/[^\s/]+\.[^\s]+$/.test(v), 'Use a full https:// link');

function price(required: boolean, min = 100, max = 50_000) {
  return z
    .string()
    .optional()
    .transform((v, ctx) => {
      let cents: number | null;
      try {
        cents = parseDollars(v);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
        return null;
      }
      if (cents === null) {
        if (required) ctx.addIssue({ code: 'custom', message: 'Enter a price' });
        return null;
      }
      if (cents < min || cents > max) {
        ctx.addIssue({ code: 'custom', message: `Between $${min / 100} and $${max / 100}` });
      }
      return cents;
    });
}

const checkbox = z
  .string()
  .optional()
  .transform((v) => v === 'on' || v === 'true');

export const profileSchema = z.object({
  displayName: z.string().trim().min(2, 'At least 2 characters').max(80),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, 'At least 3 characters')
    .max(40)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Lowercase letters, numbers and single hyphens only')
    .refine((s) => !RESERVED_SLUGS.has(s), 'That address is reserved'),
  bio: optionalText(1000),
  homeRegion: optionalText(60),
  disciplines: z.array(z.enum(DISCIPLINES)).default([]),
  instagramUrl: httpsUrl,
  websiteUrl: httpsUrl,
  defaultSinglePrice: price(false),
  /** "I agree to the photographer terms" (needed until they've agreed to the current ones). */
  acceptTerms: checkbox,
});
export type ProfileInput = z.output<typeof profileSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Field names of checkbox groups in the gallery form (for `formToObject`). */
export const GALLERY_ARRAYS = ['waves', 'packageCount', 'packagePrice'];

const textList = z.array(z.string()).default([]);

export const gallerySchema = z
  .object({
    title: optionalText(120),
    singlePrice: price(true),
    wholeRaceBundlePrice: price(false),
    hubVisibility: checkbox,
    crossPhotographerBundles: checkbox,
    accreditationConfirmed: checkbox,
    kitMatching: checkbox,
    /** "Which waves did you shoot?": each ticked box carries its races' ids, comma-separated. */
    waves: z
      .array(z.string())
      .default([])
      .transform((values) => [
        ...new Set(values.flatMap((v) => v.split(',')).filter((id) => UUID.test(id.trim()))),
      ]),
    /** Set when the form showed the wave choice, so ticking none is an error, not "all". */
    wavesShown: z
      .string()
      .optional()
      .transform((v) => v === '1'),
    /** Package rows ("5 for $35"), parallel lists; rows left blank are dropped. */
    packageCount: textList,
    packagePrice: textList,
  })
  .transform(({ packageCount, packagePrice, ...input }, ctx) => {
    const packages: PhotoPackage[] = [];
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', path: ['packages'], message });
    const rows = Math.max(packageCount.length, packagePrice.length);
    for (let i = 0; i < rows; i++) {
      const count = (packageCount[i] ?? '').trim();
      const amount = (packagePrice[i] ?? '').trim();
      if (!count && !amount) continue;
      if (!/^\d{1,3}$/.test(count)) {
        issue('Give each package a number of photos');
        return z.NEVER;
      }
      let cents: number | null;
      try {
        cents = parseDollars(amount);
      } catch (err) {
        issue((err as Error).message);
        return z.NEVER;
      }
      packages.push({ photoCount: Number(count), priceCents: cents ?? 0 });
    }
    if (packages.length > MAX_PACKAGES) {
      issue(`Up to ${MAX_PACKAGES} packages`);
      return z.NEVER;
    }
    // Zod only runs this once every field is valid, so the (required) single price is set.
    const problem = checkPackages(input.singlePrice!, packages);
    if (problem) issue(problem);
    return { ...input, packages: packages.sort((a, b) => a.photoCount - b.photoCount) };
  })
  .superRefine((input, ctx) => {
    if (input.wavesShown && input.waves.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['waves'], message: 'Tick at least one wave' });
    }
  });
export type GalleryInput = z.output<typeof gallerySchema>;

/** A province or state from the region picker ("CA-ON") → { country, code }. */
const regionField = z.string('Pick the province or state').transform((key, ctx) => {
  const region = regionByKey(key);
  if (!region) {
    ctx.addIssue({ code: 'custom', message: 'Pick the province or state' });
    return z.NEVER;
  }
  return { country: region.country, code: region.code };
});

export const customEventSchema = z.object({
  name: z.string().trim().min(3, 'At least 3 characters').max(120),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the race date'),
  locationName: optionalText(120),
  region: regionField,
  discipline: z.enum(DISCIPLINES, 'Pick a discipline'),
});
export type CustomEventInput = z.output<typeof customEventSchema>;

export const importSchema = z.object({
  url: z.string().trim().url('Paste the full results link'),
  region: regionField,
  eventDate: z
    .string()
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => v === undefined || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Pick the race date'),
});

/**
 * FormData → plain object; fields listed in `arrays` (checkbox groups) become arrays. Files are
 * left out.
 */
export function formToObject(form: FormData, arrays: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set(form.keys())) {
    if (key.startsWith('$')) continue; // React's internal action fields
    if (form.get(key) instanceof Blob) continue; // uploaded files are read separately
    out[key] = arrays.includes(key) ? form.getAll(key).map(String) : String(form.get(key));
  }
  for (const key of arrays) out[key] ??= [];
  return out;
}

export interface FormState {
  error?: string;
  fieldErrors?: Record<string, string>;
  ok?: string;
  /** What was submitted, so a rejected form keeps the user's input (React resets forms). */
  values?: Record<string, unknown>;
}

export function fieldErrors(error: z.ZodError): FormState {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? 'form');
    errors[key] ??= issue.message;
  }
  return { fieldErrors: errors };
}

/** A rejected submission: field errors plus the submitted values. */
export function rejected(
  form: FormData,
  errors: Record<string, string> | z.ZodError,
  arrays: string[] = [],
): FormState {
  const fieldErrorsOut = errors instanceof z.ZodError ? fieldErrors(errors).fieldErrors : errors;
  return { fieldErrors: fieldErrorsOut, values: formToObject(form, arrays) };
}

/**
 * Manual camera clock correction from "how far off was the camera": "1:00:20", "45", "2:30".
 * Returns the offset to add to camera time (positive when the camera was slow), or null.
 */
export function parseClockOffset(direction: string, amount: string): number | null {
  if (direction !== 'slow' && direction !== 'fast') return null;
  if (!/^\s*\d{1,5}(:\d{1,2}){0,2}\s*$/.test(amount)) return null;
  const parts = amount.trim().split(':').map(Number);
  // Minutes and seconds after the first field must be under 60.
  if (parts.slice(1).some((p) => p >= 60)) return null;
  const seconds = parts.reduce((total, p) => total * 60 + p, 0);
  if (seconds > 14 * 3600) return null;
  return (direction === 'slow' ? 1 : -1) * seconds * 1000;
}
