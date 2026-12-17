'use server';
/**
 * Cart and checkout. Server actions are public endpoints: the cart only holds photo ids, and
 * checkout prices everything again from the database before creating the order.
 */
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { readCart, readProvince, writeCart, writeProvince } from '@/lib/cart';
import { attachPayment, checkoutLines, createOrder, isProvince, quoteCart } from '@/lib/checkout';
import { getDb } from '@/lib/db';
import { formatPrice } from '@/lib/format';
import type { FormState } from '@/lib/schemas';
import { appUrl, createStripeCheckout, getStripe } from '@/lib/stripe';

export async function addToCartAction(form: FormData): Promise<void> {
  const ids = form.getAll('photoId').map(String);
  await writeCart([...(await readCart()), ...ids]);
  refresh();
}

export async function removeFromCartAction(form: FormData): Promise<void> {
  const remove = new Set(form.getAll('photoId').map(String));
  await writeCart((await readCart()).filter((id) => !remove.has(id)));
  refresh();
}

export async function setProvinceAction(form: FormData): Promise<void> {
  const province = form.get('province');
  if (isProvince(province)) await writeProvince(province);
  refresh();
}

const checkoutSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter the email to send your photos to'),
});

export async function checkoutAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = checkoutSchema.safeParse({ email: form.get('email') ?? '' });
  if (!parsed.success) {
    return {
      fieldErrors: { email: parsed.error.issues[0]!.message },
      values: { email: String(form.get('email') ?? '') },
    };
  }
  const stripe = getStripe();
  if (!stripe) return { error: 'Checkout is not set up yet (no Stripe key).' };

  const db = getDb();
  const quote = await quoteCart(db, await readCart(), await readProvince());
  if (!quote) return { error: 'Your cart is empty.' };
  const order = await createOrder(db, quote, parsed.data.email);
  const base = appUrl();
  const session = await createStripeCheckout(stripe, {
    orderId: order.id,
    email: parsed.data.email,
    currency: quote.currency,
    lines: checkoutLines(quote, (cents) => formatPrice(cents, quote.currency)),
    successUrl: `${base}/checkout/done?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${base}/cart`,
  });
  await attachPayment(db, order.id, session.id);
  redirect(session.url);
}
