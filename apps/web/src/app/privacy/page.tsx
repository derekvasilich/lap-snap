import type { Metadata } from 'next';
import Link from 'next/link';
import { PolicyPage, PolicySection } from '@/components/policy';
import { KIT_RETENTION_DAYS, SUPPORT_EMAIL } from '@/lib/policies';
import { routes } from '@/lib/routes';

export const metadata: Metadata = { title: 'Privacy policy' };

const mail = <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>;

export default function PrivacyPage() {
  return (
    <PolicyPage
      title="Privacy policy"
      updated="December 18, 2026"
      summary={
        <ul className="ml-5 list-disc space-y-1">
          <li>We use race results and photos to show riders the photos they’re in.</li>
          <li>We never see your card details. Stripe handles payments.</li>
          <li>No ads, no tracking scripts, no selling your data.</li>
          <li>
            We don’t use face recognition. Kit data for look-alike suggestions is never made for
            youth races and is deleted {KIT_RETENTION_DAYS} days after a gallery is published.
          </li>
          <li>Want your photos hidden or your data removed? Email {mail}.</li>
        </ul>
      }
    >
      <PolicySection title="1. Who we are">
        <p>
          LapSnap is operated by Dealer Gear Inc. (“LapSnap”, “we”), in Canada. This policy covers
          the LapSnap website and the information we handle for riders, buyers and photographers.
        </p>
      </PolicySection>

      <PolicySection title="2. What we collect">
        <p>
          <strong>Race results.</strong> We import results that event timers publish (for example on
          Zone4, racetiming.ca and CrossMgr): riders’ names, plate numbers, teams, categories, lap
          times and placings. We use them to match photos to riders and to tell each rider’s race
          story.
        </p>
        <p>
          <strong>Photos and tags.</strong> Photographers upload race photos. We read plate numbers
          and jersey text in them, mark where each rider is in the photo, and record which riders
          each photo shows. Photographers’ corrections to tags are kept to improve how well LapSnap
          tags photos.
        </p>
        <p>
          <strong>Kit data for look-alike suggestions.</strong> To suggest riders whose plates can’t
          be read, LapSnap can turn each rider’s clothing in a photo (kit colours and patterns) into
          a set of numbers and compare it with riders already tagged in the same gallery. This is
          not face recognition and is only used within that gallery. It is never made for a gallery
          with youth races, and we delete it {KIT_RETENTION_DAYS} days after the gallery is first
          published, or sooner if the photographer turns the feature off.
        </p>
        <p>
          <strong>Buyers.</strong> When you buy photos we keep your email address, what you bought,
          what you paid and your country and province or state (for sales tax). Stripe takes your
          payment. Your card details go to Stripe, never to us.
        </p>
        <p>
          <strong>Accounts.</strong> If you sign in, we keep your email address and display name. If
          you tag yourself in a photo (“Is this you?”), we record that your account added the tag.
        </p>
        <p>
          <strong>Photo alerts.</strong> If you ask us to email you when photos of a rider are
          posted, we keep your email address with the event, plate number and rider name you chose.
        </p>
        <p>
          <strong>Photographers.</strong> We keep your profile (name, bio, pictures, links, region),
          your prices and settings, and your sales and payouts. Stripe collects the identity and
          bank details needed to pay you. We only keep your Stripe account ID.
        </p>
      </PolicySection>

      <PolicySection title="3. How we use it">
        <ul>
          <li>To find and show riders the photos they’re in, and to sell and deliver them.</li>
          <li>To send receipts, download links and the photo alerts you asked for.</li>
          <li>To pay photographers, handle refunds and chargebacks, and keep tax records.</li>
          <li>To keep LapSnap secure and working, and to improve how well it tags photos.</li>
        </ul>
        <p>We don’t sell your information or use it for advertising.</p>
      </PolicySection>

      <PolicySection title="4. Who we share it with">
        <ul>
          <li>
            <strong>Photographers</strong> see which of their photos sold and for how much, but not
            who bought them.
          </li>
          <li>
            <strong>Service providers</strong> who run LapSnap for us: Amazon Web Services (hosting,
            sign-in and email, in Canada) and Stripe (payments and photographer payouts).
          </li>
          <li>
            <strong>Anyone, for public pages.</strong> Published galleries, race results and rider
            tags on them are public, like the results they come from.
          </li>
          <li>When the law requires it.</li>
        </ul>
      </PolicySection>

      <PolicySection title="5. Cookies">
        <p>We only use cookies LapSnap needs to work. There are no analytics or ad cookies.</p>
        <ul>
          <li>Sign-in cookies, to keep you signed in.</li>
          <li>A cart cookie, to remember the photos in your cart.</li>
          <li>A region cookie, to remember which region’s events you want to see.</li>
        </ul>
      </PolicySection>

      <PolicySection title="6. How long we keep it">
        <ul>
          <li>Kit data: {KIT_RETENTION_DAYS} days after the gallery is first published.</li>
          <li>
            Orders: as long as buyers can download their photos, and as long as tax and accounting
            law requires.
          </li>
          <li>
            Photos and tags: while the photographer keeps them on LapSnap. Sold photos stay
            available to their buyers.
          </li>
          <li>Accounts: until you ask us to close yours.</li>
        </ul>
      </PolicySection>

      <PolicySection title="7. Your choices">
        <ul>
          <li>
            <strong>Hide photos of you.</strong> Email {mail} and we’ll hide your photos or remove a
            tag. Photographers can also remove tags or photos at any time.
          </li>
          <li>
            <strong>See, fix or delete your information.</strong> Email {mail}. We may need to keep
            some records, like orders, for tax law.
          </li>
          <li>
            <strong>Lost your download link?</strong>{' '}
            <Link href={routes.downloads()}>Get it again</Link> with the email you bought with.
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="8. Young riders">
        <p>
          Youth races are shown like any other race, but kit data for look-alike suggestions is
          never made for them. A parent or guardian can ask us to hide a young rider’s photos or
          remove their tags by emailing {mail}.
        </p>
      </PolicySection>

      <PolicySection title="9. Changes and questions">
        <p>
          If we change this policy, we’ll update the date at the top, and tell signed-in users about
          big changes. Questions or complaints? Email {mail}.
        </p>
      </PolicySection>
    </PolicyPage>
  );
}
