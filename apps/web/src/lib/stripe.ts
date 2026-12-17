import 'server-only';
import Stripe from 'stripe';
import type { CheckoutLine, PaidCheckout } from './checkout';

let client: Stripe | undefined;

/** The Stripe client, or null when STRIPE_SECRET_KEY isn't set (checkout is then switched off). */
export function getStripe(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  return (client ??= new Stripe(key));
}

export function paymentsEnabled(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export interface CheckoutRequest {
  orderId: string;
  email: string;
  currency: string;
  lines: CheckoutLine[];
  successUrl: string;
  cancelUrl: string;
}

/** Stripe Checkout, hosted: card details never touch LapSnap. */
export async function createStripeCheckout(stripe: Stripe, request: CheckoutRequest) {
  const session = await stripe.checkout.sessions.create(
    {
      mode: 'payment',
      customer_email: request.email,
      client_reference_id: request.orderId,
      metadata: { orderId: request.orderId },
      // Separate charges and transfers: photographer payouts are transfers in this group.
      payment_intent_data: {
        transfer_group: request.orderId,
        metadata: { orderId: request.orderId },
      },
      line_items: request.lines
        .filter((line) => line.amountCents > 0)
        .map((line) => ({
          quantity: 1,
          price_data: {
            currency: request.currency.toLowerCase(),
            unit_amount: line.amountCents,
            product_data: {
              name: line.name,
              ...(line.description ? { description: line.description } : {}),
            },
          },
        })),
      success_url: request.successUrl,
      cancel_url: request.cancelUrl,
    },
    // Retrying the same order never creates a second payment page.
    { idempotencyKey: `checkout-${request.orderId}` },
  );
  if (!session.url) throw new Error('Stripe did not return a checkout URL');
  return { id: session.id, url: session.url };
}

export function toPaidCheckout(session: Stripe.Checkout.Session): PaidCheckout {
  return { id: session.id, paid: session.payment_status === 'paid' };
}

export function appUrl(): string {
  return (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
}
