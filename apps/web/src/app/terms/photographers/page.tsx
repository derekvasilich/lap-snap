import type { Metadata } from 'next';
import Link from 'next/link';
import { MIN_PAYOUT_CENTS, PAYOUT_HOLD_DAYS } from '@lapsnap/core';
import { PolicyPage, PolicySection } from '@/components/policy';
import {
  CLAWBACK_WINDOW_DAYS,
  formatPolicyDate,
  NEGATIVE_BALANCE_DAYS,
  PHOTOGRAPHER_TERMS_VERSION,
  REFUND_WINDOW_DAYS,
  KIT_RETENTION_DAYS,
  SUPPORT_EMAIL,
} from '@/lib/policies';
import { routes } from '@/lib/routes';

export const metadata: Metadata = { title: 'Photographer terms' };

const dollars = (cents: number) => `$${cents / 100}`;

export default function PhotographerTermsPage() {
  return (
    <PolicyPage
      title="Photographer terms"
      updated={formatPolicyDate(PHOTOGRAPHER_TERMS_VERSION)}
      summary={
        <ul className="ml-5 list-disc space-y-1">
          <li>Your photos stay yours. You let LapSnap show and sell them.</li>
          <li>LapSnap tags your photos. Look-alike suggestions are never used on youth races.</li>
          <li>You keep 100% of the price you set. Buyers pay LapSnap’s service fee.</li>
          <li>Sales are paid to your bank through Stripe after a {PAYOUT_HOLD_DAYS}-day hold.</li>
          <li>
            If a buyer is refunded or their bank reverses a sale, your share of that sale comes off
            your balance. You never lose more than you earned from the sale.
          </li>
        </ul>
      }
    >
      <PolicySection title="1. Who these terms are between">
        <p>
          LapSnap is operated by Dealer Gear Inc. (“LapSnap”, “we”). These terms apply when you
          create a photographer profile, upload photos or connect a Stripe account to get paid
          (“you”).
        </p>
      </PolicySection>

      <PolicySection title="2. Your photos">
        <ul>
          <li>You keep the copyright in every photo you upload.</li>
          <li>
            You give LapSnap a non-exclusive licence to store, tag, display (with your watermark on
            previews), and sell your photos, and to deliver full-size files to buyers. The licence
            lasts while the photos are on LapSnap and, for photos already sold, for buyers’
            continued downloads.
          </li>
          <li>
            Buyers get a personal licence to use their photos, for example to print them or post
            them online with credit. They can’t resell them.
          </li>
          <li>
            You confirm you took the photos, or have the right to sell them, and that selling them
            doesn’t break an event’s rules or anyone else’s rights.
          </li>
          <li>
            If LapSnap’s business is sold or reorganised, this licence and these terms can pass to
            the new owner.
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="3. Tagging, look-alikes and young riders">
        <ul>
          <li>
            LapSnap tags your photos for you. It reads race plates and jersey text, finds the riders
            in each photo, and matches them to the event’s results using the time each photo was
            taken.
          </li>
          <li>
            <strong>Look-alike suggestions.</strong> To find riders whose plates can’t be read,
            LapSnap can compare what riders are wearing (kit colours and patterns, not faces) with
            riders it has already tagged in the same gallery. This is on by default and you can turn
            it off for any gallery. The kit data is used only for tagging that gallery and is
            deleted {KIT_RETENTION_DAYS} days after you first publish it.
          </li>
          <li>
            <strong>Never for young riders.</strong> Look-alike suggestions never run on a gallery
            whose waves include a youth race, or a race that starts with one. You agree to turn them
            off yourself for any gallery you know includes riders under 18 that LapSnap can’t tell
            from the results, for example a mixed wave whose category names don’t say so. See our{' '}
            <Link href={routes.photographerTips()}>tips for photographers</Link> for how to keep
            youth waves in their own gallery.
          </li>
          <li>
            You check the tags. You can fix, add or remove any tag, and only you choose when a
            gallery is published.
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="4. Prices and what you’re paid">
        <ul>
          <li>You set your prices and packages, and you can change them at any time.</li>
          <li>
            You’re credited the full price of each photo you sell. When a package covers photos by
            more than one photographer, it’s split in proportion to each photographer’s list prices.
          </li>
          <li>
            Buyers pay a LapSnap service fee and tax on top. That fee pays for card processing,
            Stripe’s payout costs and LapSnap.
          </li>
          <li>
            You’re responsible for income tax on your earnings, and for registering for and charging
            sales tax if the law requires it of you.
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="5. Payouts">
        <ul>
          <li>
            Buyers pay LapSnap. We pay you by Stripe transfer to the Stripe account you connect,
            which Stripe pays out to your bank. Stripe’s own terms also apply to that account.
          </li>
          <li>
            Each sale is held for {PAYOUT_HOLD_DAYS} days before it can be paid out, so most refunds
            are settled before you’re paid.
          </li>
          <li>
            After that, you’re paid on the schedule you choose (weekly, monthly or when you reach a
            minimum of at least {dollars(MIN_PAYOUT_CENTS)}).
          </li>
          <li>
            Until you connect Stripe, we hold your earnings for you. Your payouts page shows every
            sale, refund and payout.
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="6. Refunds and chargebacks">
        <p>
          You buy from LapSnap, so LapSnap handles every refund and bank dispute. Buyers never
          contact you for one. Here’s how they affect your earnings.
        </p>
        <ul>
          <li>
            <strong>Refunds.</strong> We refund buyers under our{' '}
            <Link href={routes.refunds()}>refund policy</Link>, for example when a photo was tagged
            to the wrong rider or a file is broken, within {REFUND_WINDOW_DAYS} days of purchase.
            When we refund one of your photos, the amount you were credited for it is taken off your
            balance.
          </li>
          <li>
            <strong>Chargebacks.</strong> If a buyer’s bank reverses a payment, your share of that
            sale is taken off your balance while the dispute is open. If we win the dispute, it’s
            credited back.
          </li>
          <li>
            <strong>We pay the fees.</strong> LapSnap pays Stripe’s dispute fees and the card
            processing fees Stripe keeps on refunded sales. You never lose more than you were
            credited for the sale.
          </li>
          <li>
            <strong>Goodwill refunds are on us.</strong> If we choose to refund a buyer outside our
            refund policy, LapSnap pays for it, not you.
          </li>
          <li>
            <strong>You’ll see why.</strong> Each refund or chargeback shows on your payouts page
            with the photo and the reason.
          </li>
          <li>
            <strong>Time limit.</strong> A refund or chargeback can only be taken from your balance
            within {CLAWBACK_WINDOW_DAYS} days of the sale.
          </li>
          <li>
            <strong>If you’ve already been paid.</strong> The amount comes off your next sales, so
            your balance may go below zero for a while. If it stays below zero for{' '}
            {NEGATIVE_BALANCE_DAYS} days, or you close your account while it is, we may reverse the
            Stripe transfer for that sale or ask you to repay the amount.
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="7. Taking photos down">
        <ul>
          <li>
            You can unpublish a gallery, delete photos or delete a whole gallery at any time. Photos
            already sold stay available to their buyers.
          </li>
          <li>
            We may hide a photo when a rider opts out or asks for it to be taken down, and we’ll
            tell you why. We may remove photos or suspend an account that breaks these terms or the
            law.
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="8. Leaving LapSnap">
        <p>
          You can leave at any time. Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>{' '}
          and we’ll send you your originals and your sales history, then close your account. We pay
          out what you’re owed, less any refunds or chargebacks still to come within the time limit
          above.
        </p>
      </PolicySection>

      <PolicySection title="9. Changes and questions">
        <p>
          If we change these terms, we’ll email you at least 30 days before the change applies.
          Questions? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
      </PolicySection>
    </PolicyPage>
  );
}
