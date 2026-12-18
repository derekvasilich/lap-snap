import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { getConnectAccount, saveConnectAccount, syncConnectAccount } from '@/lib/payouts';
import { getProfile } from '@/lib/photographer';
import { routes } from '@/lib/routes';
import { appUrl, connectOnboardingUrl, createConnectAccount, getStripe } from '@/lib/stripe';

/**
 * Connect Stripe: creates the photographer's Stripe account if needed and sends them to
 * Stripe-hosted onboarding. Stripe sends them back here: `?return=1` when they finish or leave
 * (we re-check the account), or without it when the link expired (we make a fresh one).
 */
export async function GET(request: Request) {
  const user = await requireUser('/dashboard/payouts');
  const db = getDb();
  const profile = await getProfile(db, user.id);
  if (!profile) redirect('/dashboard/profile');
  const stripe = getStripe();
  if (!stripe) redirect('/dashboard/payouts?error=off');
  const returning = new URL(request.url).searchParams.has('return');

  let destination: string;
  try {
    const existing = (await getConnectAccount(db, user.id))?.accountId ?? null;
    if (returning) {
      if (existing) await syncConnectAccount(db, await stripe.accounts.retrieve(existing));
      destination = '/dashboard/payouts?from=stripe';
    } else {
      const accountId =
        existing ??
        (await saveConnectAccount(
          db,
          user.id,
          await createConnectAccount(stripe, {
            userId: user.id,
            email: user.email,
            profileUrl: `${appUrl()}${routes.photographer(profile.slug)}`,
          }),
        ));
      destination = await connectOnboardingUrl(stripe, accountId);
    }
  } catch (err) {
    console.error(JSON.stringify({ msg: 'stripe connect failed', error: String(err) }));
    destination = '/dashboard/payouts?error=connect';
  }
  redirect(destination);
}
