'use server';
import { z } from 'zod';
import { CLAIM_LINK_HOURS, signClaim } from '@/lib/auth/session-token';
import { sessionSecret } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { allowEmail, TOO_MANY_EMAILS } from '@/lib/email-limits';
import { claimConfirmationEmail } from '@/lib/email/templates';
import { getMailer } from '@/lib/mail';
import { routes } from '@/lib/routes';
import { appUrl } from '@/lib/stripe';
import { checkClaim } from '@/lib/unnamed-riders';
import { visitorKey } from '@/lib/visitor';

export interface ClaimState {
  /** The rider box the message is about. */
  riderId?: string;
  /** The confirmation email went out. */
  sent?: string;
  error?: string;
}

const email = z.string().trim().toLowerCase().email('Enter your email');

/**
 * "That's me": emails the rider a link to confirm it (no account). Only once they confirm does
 * it go to the photographer, so a typo'd or someone else's address never sends a claim.
 */
export async function claimRiderAction(_prev: ClaimState, form: FormData): Promise<ClaimState> {
  const riderId = String(form.get('riderId') ?? '');
  const participantId = String(form.get('participantId') ?? '');
  const parsed = email.safeParse(form.get('email') ?? '');
  if (!parsed.success) return { riderId, error: parsed.error.issues[0]!.message };
  const check = await checkClaim(getDb(), parsed.data, riderId, participantId);
  if (!check.ok) return { riderId, error: check.message };
  const visitor = await visitorKey();
  if (!(await allowEmail(getDb(), { kind: 'claim', recipient: parsed.data, visitor }))) {
    return { riderId, error: TOO_MANY_EMAILS };
  }
  const token = await signClaim({ email: parsed.data, riderId, participantId }, sessionSecret());
  try {
    await getMailer().send(
      claimConfirmationEmail({
        to: parsed.data,
        riderName: check.rider.fullName,
        eventName: check.rider.eventName,
        confirmUrl: `${appUrl()}${routes.confirmClaim(token)}`,
        cropUrl: `${appUrl()}/api/riders/${riderId}/crop?size=s`,
        hours: CLAIM_LINK_HOURS,
      }),
    );
  } catch (err) {
    console.error(JSON.stringify({ msg: 'claim email failed', error: String(err) }));
    return { riderId, error: "We couldn't send the email just now. Please try again soon." };
  }
  return { riderId, sent: parsed.data };
}
