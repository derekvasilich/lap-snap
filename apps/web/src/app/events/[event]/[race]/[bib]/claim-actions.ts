'use server';
import { refresh } from 'next/cache';
import { getCurrentUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { claimRider } from '@/lib/unnamed-riders';

export interface ClaimState {
  /** The rider box the message is about. */
  riderId?: string;
  ok?: boolean;
  signIn?: boolean;
  error?: string;
}

/** "That's me": sent to the photographer to confirm. Needs a sign-in (a brake on mischief). */
export async function claimRiderAction(_prev: ClaimState, form: FormData): Promise<ClaimState> {
  const riderId = String(form.get('riderId') ?? '');
  const user = await getCurrentUser();
  if (!user) return { riderId, signIn: true };
  const result = await claimRider(
    getDb(),
    user.id,
    riderId,
    String(form.get('participantId') ?? ''),
  );
  if (!result.ok) return { riderId, error: result.message };
  refresh();
  return { riderId, ok: true };
}
