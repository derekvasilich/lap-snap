/**
 * Caps on emails a visitor can make us send (claim links, lost download links, removal
 * requests), so the forms can't be used to flood someone's inbox. Counted per recipient (any
 * kind of email) and per visitor (a keyed hash of their IP address) over the last hour.
 */
import { and, count, eq, gte, lt } from 'drizzle-orm';
import { emailSends, type AnyDatabase } from '@lapsnap/db';

export const PER_RECIPIENT_PER_HOUR = 5;
export const PER_VISITOR_PER_HOUR = 20;
const HOUR_MS = 3_600_000;
/** How long the log is kept: long enough to count, short enough to hold little. */
const KEEP_MS = 24 * HOUR_MS;

export const TOO_MANY_EMAILS =
  'We’ve sent a lot of emails for this lately. Please try again in an hour.';

/**
 * Whether to send one more email of ``kind`` to ``recipient`` for ``visitor``; if so, it's
 * logged. ``recipient`` is the person it's about (for a removal request, the requester).
 */
export async function allowEmail(
  db: AnyDatabase,
  send: { kind: string; recipient: string; visitor: string },
  now = new Date(),
): Promise<boolean> {
  await db.delete(emailSends).where(lt(emailSends.createdAt, new Date(now.getTime() - KEEP_MS)));
  const since = new Date(now.getTime() - HOUR_MS);
  const recipient = send.recipient.trim().toLowerCase();
  const [toThem] = await db
    .select({ n: count() })
    .from(emailSends)
    .where(and(eq(emailSends.recipient, recipient), gte(emailSends.createdAt, since)));
  const [fromThem] = await db
    .select({ n: count() })
    .from(emailSends)
    .where(and(eq(emailSends.visitor, send.visitor), gte(emailSends.createdAt, since)));
  if (toThem!.n >= PER_RECIPIENT_PER_HOUR || fromThem!.n >= PER_VISITOR_PER_HOUR) return false;
  await db
    .insert(emailSends)
    .values({ kind: send.kind, recipient, visitor: send.visitor, createdAt: now });
  return true;
}
