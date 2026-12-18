/** Payouts as Stripe Connect transfers from the platform balance to a connected account. */
import Stripe from 'stripe';
import { PayoutRefused, type TransferRequest, type Transfers } from './run-payouts';

const transferGroup = (payoutId: string) => `payout-${payoutId}`;

/**
 * Errors worth retrying on the next run: Stripe or the network being unavailable, our own
 * configuration, or platform funds that haven't settled yet. Anything else Stripe refused for
 * this transfer (e.g. the account can't receive transfers), so the payout fails.
 */
function isTemporary(err: unknown): boolean {
  if (!(err instanceof Stripe.errors.StripeError)) return true;
  if (err instanceof Stripe.errors.StripeInvalidRequestError) {
    return err.code === 'balance_insufficient';
  }
  return !(err instanceof Stripe.errors.StripePermissionError);
}

export function stripeTransfers(stripe: Stripe): Transfers {
  return {
    async find(payoutId) {
      const found = await stripe.transfers.list({
        transfer_group: transferGroup(payoutId),
        limit: 1,
      });
      return found.data[0]?.id ?? null;
    },

    async create(request: TransferRequest) {
      try {
        const transfer = await stripe.transfers.create(
          {
            amount: request.amountCents,
            currency: request.currency.toLowerCase(),
            destination: request.accountId,
            transfer_group: transferGroup(request.payoutId),
            description: 'LapSnap photo sales',
            metadata: { payoutId: request.payoutId, photographerId: request.photographerId },
          },
          { idempotencyKey: request.attemptKey },
        );
        return transfer.id;
      } catch (err) {
        if (isTemporary(err)) throw err;
        throw new PayoutRefused((err as Error).message);
      }
    },
  };
}
