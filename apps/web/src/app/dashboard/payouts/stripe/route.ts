import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { getConnectAccount } from '@/lib/payouts';
import { connectDashboardUrl, getStripe } from '@/lib/stripe';

/** Opens the photographer's Stripe Express dashboard (bank details, payouts to their bank). */
export async function GET() {
  const user = await requireUser('/dashboard/payouts');
  const account = await getConnectAccount(getDb(), user.id);
  const stripe = getStripe();
  if (!stripe || !account?.accountId) redirect('/dashboard/payouts');

  let destination: string;
  try {
    destination = await connectDashboardUrl(stripe, account.accountId);
  } catch (err) {
    console.error(JSON.stringify({ msg: 'stripe login link failed', error: String(err) }));
    destination = '/dashboard/payouts?error=dashboard';
  }
  redirect(destination);
}
