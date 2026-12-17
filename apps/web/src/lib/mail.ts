import 'server-only';
import { getDb } from './db';
import { mailerFromEnv, type Mailer } from './email/mailer';
import { sendOrderConfirmation } from './order-emails';
import { appUrl } from './stripe';

let mailer: Mailer | undefined;

/** SES in AWS (EMAIL_FROM), Mailpit locally (MAILPIT_URL), else logged to the console. */
export function getMailer(): Mailer {
  return (mailer ??= mailerFromEnv());
}

/** Send the order confirmation once the order is paid (a no-op if it already went out). */
export function confirmPaidOrder(orderId: string): Promise<boolean> {
  return sendOrderConfirmation(getDb(), getMailer(), orderId, { appUrl: appUrl() });
}

/** For the buyer's own requests: a failed email is logged, never shown as a failed page. */
export async function confirmPaidOrderQuietly(orderId: string): Promise<void> {
  try {
    await confirmPaidOrder(orderId);
  } catch (err) {
    console.error(
      JSON.stringify({ msg: 'order confirmation email failed', orderId, error: String(err) }),
    );
  }
}
