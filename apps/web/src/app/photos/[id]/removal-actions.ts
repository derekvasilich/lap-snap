'use server';
import { z } from 'zod';
import { getDb } from '@/lib/db';
import { allowEmail, TOO_MANY_EMAILS } from '@/lib/email-limits';
import { removalRequestEmail } from '@/lib/email/templates';
import { getMailer } from '@/lib/mail';
import { SUPPORT_EMAIL } from '@/lib/policies';
import { routes } from '@/lib/routes';
import { appUrl } from '@/lib/stripe';
import { REMOVAL_REASONS, type RemovalReason } from '@/lib/removal-reasons';
import { requestRemoval } from '@/lib/takedowns';
import { visitorKey } from '@/lib/visitor';

export interface RemovalState {
  ok?: boolean;
  error?: string;
}

const schema = z.object({
  photoId: z.string(),
  email: z.string().trim().toLowerCase().email('Enter your email so we can reply'),
  reason: z.enum(Object.keys(REMOVAL_REASONS) as [RemovalReason, ...RemovalReason[]], {
    message: 'Pick a reason',
  }),
  details: z
    .string()
    .trim()
    .max(1000)
    .transform((v) => v || null),
});

/** "Request removal": saved, and emailed to support to handle by hand. */
export async function requestRemovalAction(
  _prev: RemovalState,
  form: FormData,
): Promise<RemovalState> {
  const parsed = schema.safeParse({
    photoId: form.get('photoId') ?? '',
    email: form.get('email') ?? '',
    reason: form.get('reason') ?? '',
    details: form.get('details') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]!.message };
  const db = getDb();
  const visitor = await visitorKey();
  if (!(await allowEmail(db, { kind: 'removal', recipient: parsed.data.email, visitor }))) {
    return { error: TOO_MANY_EMAILS };
  }
  const saved = await requestRemoval(db, parsed.data);
  if (!saved) return { error: 'That photo isn’t available.' };
  try {
    await getMailer().send(
      removalRequestEmail({
        to: SUPPORT_EMAIL,
        photoUrl: `${appUrl()}${routes.photo(parsed.data.photoId)}`,
        requesterEmail: parsed.data.email,
        reason: saved.reason,
        details: parsed.data.details,
        eventName: saved.eventName,
        photographerName: saved.photographerName,
      }),
    );
  } catch (err) {
    // Saved either way: support also works from the list of open requests.
    console.error(
      JSON.stringify({ msg: 'removal email failed', id: saved.id, error: String(err) }),
    );
  }
  return { ok: true };
}
