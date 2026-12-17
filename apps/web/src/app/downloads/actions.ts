'use server';
import { z } from 'zod';
import { getDb } from '@/lib/db';
import { getMailer } from '@/lib/mail';
import { resendOrderLinks } from '@/lib/order-emails';
import type { FormState } from '@/lib/schemas';
import { appUrl } from '@/lib/stripe';

const schema = z.object({
  email: z.string().trim().toLowerCase().email('Enter the email you used at checkout'),
});

/** The same answer whether or not there are orders, so this can't reveal who bought photos. */
const LINKS_SENT =
  "If you've bought photos with that email, we've sent your download links. Check your inbox (and spam folder).";

export async function resendLinksAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = schema.safeParse({ email: form.get('email') ?? '' });
  if (!parsed.success) {
    return {
      fieldErrors: { email: parsed.error.issues[0]!.message },
      values: { email: String(form.get('email') ?? '') },
    };
  }
  try {
    await resendOrderLinks(getDb(), getMailer(), parsed.data.email, { appUrl: appUrl() });
  } catch (err) {
    console.error(JSON.stringify({ msg: 'order links email failed', error: String(err) }));
    return { error: "We couldn't send the email just now. Please try again in a few minutes." };
  }
  return { ok: LINKS_SENT };
}
