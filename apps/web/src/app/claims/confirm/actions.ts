'use server';
import { sessionSecret } from '@/lib/auth/session';
import { verifyClaim } from '@/lib/auth/session-token';
import { getDb } from '@/lib/db';
import { claimRider } from '@/lib/unnamed-riders';

export interface ConfirmState {
  ok?: boolean;
  error?: string;
}

/** The rider pressed "Yes, it's me": the claim goes to the photographer to check. */
export async function confirmClaimAction(
  _prev: ConfirmState,
  form: FormData,
): Promise<ConfirmState> {
  const claim = await verifyClaim(String(form.get('t') ?? ''), sessionSecret());
  if (!claim) return { error: 'This link has expired. Find the photo again and tap “That’s me”.' };
  const result = await claimRider(getDb(), claim.email, claim.riderId, claim.participantId);
  return result.ok ? { ok: true } : { error: result.message };
}
