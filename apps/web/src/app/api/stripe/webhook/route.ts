import type Stripe from 'stripe';
import { fulfilCheckout } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { confirmPaidOrder } from '@/lib/mail';
import { getStripe, toPaidCheckout } from '@/lib/stripe';

const FULFIL_ON = new Set<string>([
  'checkout.session.completed',
  // Bank debits and similar settle later than the checkout.
  'checkout.session.async_payment_succeeded',
]);

/** Stripe events, signature-checked. Fulfilment is idempotent, so retries are harmless. */
export async function POST(request: Request) {
  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !secret) return new Response('Payments are not configured', { status: 503 });
  const signature = request.headers.get('stripe-signature');
  if (!signature) return new Response('Missing signature', { status: 400 });

  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(await request.text(), signature, secret);
  } catch {
    return new Response('Bad signature', { status: 400 });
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
