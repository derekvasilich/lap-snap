import 'server-only';
import Stripe from 'stripe';
import type { CheckoutLine, PaidCheckout } from './checkout';
import { isPublicUrl } from './public-url';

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

// ── Stripe Connect (photographer payouts) ──────────────────────────────────────────────

/**
 * A photographer's Stripe account: Express (Stripe-hosted onboarding and dashboard). LapSnap
 * pays Stripe's fees and is responsible for refunds and disputes (charges are on the platform;
 * photographers only receive transfers).
 *
 * Requests card_payments as well as transfers: outside the US, Stripe only allows
 * transfers-only accounts on its recipient agreement, which is for cross-border payouts.
 */
export async function createConnectAccount(
  stripe: Stripe,
  photographer: { userId: string; email: string; profileUrl: string },
): Promise<string> {
  const account = await stripe.accounts.create(
    {
      country: 'CA',
      email: photographer.email,
      controller: {
        stripe_dashboard: { type: 'express' },
        fees: { payer: 'application' },
        losses: { payments: 'application' },
        requirement_collection: 'stripe',
      },
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      business_profile: {
        mcc: '7221', // Photographic studios
        product_description: 'Race photos sold through LapSnap',
        // Stripe rejects addresses it can't reach (localhost in development).
        ...(isPublicUrl(photographer.profileUrl) ? { url: photographer.profileUrl } : {}),
      },
      metadata: { userId: photographer.userId },
    },
    // Double clicks never create two accounts.
    { idempotencyKey: `connect-account-${photographer.userId}` },
  );
  return account.id;
}

/** Stripe-hosted onboarding (or the rest of it). Links are single-use and expire. */
export async function connectOnboardingUrl(stripe: Stripe, accountId: string): Promise<string> {
  const link = await stripe.accountLinks.create({
    account: accountId,
    type: 'account_onboarding',
    // Ask for everything now, so payouts aren't paused for more details later.
    collection_options: { fields: 'eventually_due' },
    refresh_url: `${appUrl()}/dashboard/payouts/connect`,
    return_url: `${appUrl()}/dashboard/payouts/connect?return=1`,
  });
  return link.url;
}

/** One-time sign-in link to the photographer's Stripe Express dashboard. */
export async function connectDashboardUrl(stripe: Stripe, accountId: string): Promise<string> {
  return (await stripe.accounts.createLoginLink(accountId)).url;
}
