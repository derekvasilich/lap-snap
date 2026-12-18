import type Stripe from 'stripe';
import { fulfilCheckout } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { confirmPaidOrder } from '@/lib/mail';
import { syncConnectAccount } from '@/lib/payouts';
import { getStripe, toPaidCheckout } from '@/lib/stripe';

const FULFIL_ON = new Set<string>([
  'checkout.session.completed',
  // Bank debits and similar settle later than the checkout.
  'checkout.session.async_payment_succeeded',
]);

/**
 * Stripe events, signature-checked. Fulfilment and account syncing are idempotent, so retries
 * are harmless. Platform events and connected-account events (account.updated) come from two
 * webhook endpoints in Stripe, each with its own signing secret; locally, `stripe listen` uses
 * one secret for both.
 */
export async function POST(request: Request) {
  const stripe = getStripe();
  const secrets = [
    process.env.STRIPE_WEBHOOK_SECRET,
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
  ].filter((s): s is string => Boolean(s));
  if (!stripe || secrets.length === 0) {
    return new Response('Payments are not configured', { status: 503 });
  }
  const signature = request.headers.get('stripe-signature');
  if (!signature) return new Response('Missing signature', { status: 400 });

  const body = await request.text();
  let event: Stripe.Event | null = null;
  for (const secret of secrets) {
    try {
      event = await stripe.webhooks.constructEventAsync(body, signature, secret);
      break;
    } catch {
      // Try the other endpoint's secret.
    }
  }
  if (!event) return new Response('Bad signature', { status: 400 });
  if (event.type === 'account.updated') {
    await syncConnectAccount(getDb(), event.data.object);
  }
  if (FULFIL_ON.has(event.type)) {
    const paid = await fulfilCheckout(
      getDb(),
      toPaidCheckout(event.data.object as Stripe.Checkout.Session),
    );
    // If the email fails, this throws: Stripe retries the webhook and it's sent then.
    if (paid) await confirmPaidOrder(paid.orderId);
  }
  return Response.json({ received: true });
}
