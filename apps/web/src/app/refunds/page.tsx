import type { Metadata } from 'next';
import Link from 'next/link';
import { PolicyPage, PolicySection } from '@/components/policy';
import { REFUND_WINDOW_DAYS, SUPPORT_EMAIL } from '@/lib/policies';

export const metadata: Metadata = { title: 'Refund policy' };

const mail = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Refund request')}`;

export default function RefundPolicyPage() {
  return (
    <PolicyPage
      title="Refund policy"
      updated="December 17, 2026"
      summary={
        <p>
          If something’s wrong with a photo you bought, such as it isn’t you or the file won’t
          download, email us within {REFUND_WINDOW_DAYS} days and we’ll refund it in full. Photos
          are digital and yours as soon as you pay, so we can’t refund a change of mind.
        </p>
      }
    >
      <PolicySection title="When we refund">
        <p>We refund the photo in full, including its share of the service fee and tax, when:</p>
        <ul>
          <li>
            <strong>It isn’t you.</strong> The photo was tagged to the wrong rider and you’re not in
            it.
          </li>
          <li>
            <strong>The file doesn’t work.</strong> It won’t download or open, or it’s damaged, and
            a fresh download link doesn’t fix it.
          </li>
          <li>
            <strong>You paid twice.</strong> You were charged twice for one order, or bought the
            same photo in two orders.
          </li>
          <li>
            <strong>It isn’t what the preview showed.</strong> The full-size photo is cropped
            differently or of clearly lower quality than its preview.
          </li>
        </ul>
        <p>
          If only some photos in an order are affected, we refund just those. For a package (such as
          a set number of photos for one price), we refund that photo’s share of the package price.
        </p>
      </PolicySection>

      <PolicySection title="When we don’t">
        <ul>
          <li>You changed your mind or like another photo better after buying.</li>
          <li>The photo matched its preview but you hoped for something different.</li>
          <li>You ask more than {REFUND_WINDOW_DAYS} days after buying.</li>
        </ul>
        <p>
          We may also decline repeated requests from the same buyer. Nothing here limits any rights
          you have under consumer protection law.
        </p>
      </PolicySection>

      <PolicySection title="How to ask">
        <p>
          Email <a href={mail}>{SUPPORT_EMAIL}</a> from the address you used at checkout. Tell us
          which photos and what’s wrong; a link to each photo helps. We reply within two business
          days.
        </p>
        <p>
          Lost your receipt? <Link href="/downloads">Get your download link again</Link>.
        </p>
      </PolicySection>

      <PolicySection title="What happens next">
        <ul>
          <li>The refund goes back to the card or account you paid with.</li>
          <li>It usually shows up within 5 to 10 business days, depending on your bank.</li>
          <li>Refunded photos can no longer be downloaded.</li>
        </ul>
      </PolicySection>

      <PolicySection title="Please talk to us before your bank">
        <p>
          Disputing a charge with your bank takes weeks and costs the photographer. Emailing us is
          faster, and if your request fits this policy we’ll refund you directly.
        </p>
      </PolicySection>

      <PolicySection title="Who handles refunds">
        <p>
          You buy from LapSnap, so LapSnap handles every refund, whichever photographer took the
          photo. You never need to contact the photographer.
        </p>
      </PolicySection>
    </PolicyPage>
  );
}
