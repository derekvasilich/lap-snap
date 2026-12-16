import { z } from 'zod';
import type { ImportRequest } from '../import';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export const importRequestSchema = z.object({
  url: z.url({ protocol: /^https?$/ }),
  timeZone: z.string().min(1).optional(),
  overrides: z
    .object({
      eventDate: date.optional(),
      discipline: z
        .enum([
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
        ])
        .optional(),
      raceStarts: z.record(z.string(), z.number().int().positive()).optional(),
      final: z.boolean().optional(),
    })
    .optional(),
  force: z.boolean().optional(),
}) satisfies z.ZodType<ImportRequest>;

export function parseImportRequest(input: unknown): ImportRequest {
  return importRequestSchema.parse(input);
}
