import { NextResponse, type NextRequest } from 'next/server';
import { writeCart } from '@/lib/cart';
import { downloadTokenForPayment, fulfilCheckout } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { confirmPaidOrderQuietly } from '@/lib/mail';
import { getStripe, toPaidCheckout } from '@/lib/stripe';

/**
 * Stripe sends the buyer here after paying. Fulfil straight away (the webhook may not have
 * arrived yet; fulfilment is idempotent), empty the cart, and show the downloads.
 */
export async function GET(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get('session_id') ?? '';
  const stripe = getStripe();
  const db = getDb();
  if (!stripe || !/^cs_[\w]+$/.test(sessionId)) {
    return NextResponse.redirect(new URL('/cart', request.url));
  }
  const token = await downloadTokenForPayment(db, sessionId);
  if (!token) return NextResponse.redirect(new URL('/cart', request.url));
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const paid = await fulfilCheckout(db, toPaidCheckout(session));
  if (paid) await confirmPaidOrderQuietly(paid.orderId);
  await writeCart([]);
  return NextResponse.redirect(new URL(`/downloads/${token}`, request.url), 303);
}
