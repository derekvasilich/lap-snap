import type { Metadata } from 'next';
import Link from 'next/link';
import { sessionSecret } from '@/lib/auth/session';
import { verifyClaim } from '@/lib/auth/session-token';
import { ConfirmClaimForm } from './confirm-form';

export const metadata: Metadata = { title: 'Is this you?', robots: { index: false } };

/**
 * The link in a rider's "Is this you?" email. Confirming takes a button press, not just opening
 * the page: mail scanners open links on their own.
 */
export default async function ConfirmClaimPage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string }>;
}) {
  const { t } = await searchParams;
  const claim = await verifyClaim(t, sessionSecret());
  return (
    <article className="mx-auto max-w-md space-y-5 py-8 text-center">
      <h1 className="text-3xl font-black">Is this you?</h1>
      {claim ? (
        <>
          <img
            src={`/api/riders/${claim.riderId}/crop?size=s`}
            alt="The rider you said is you"
            className="mx-auto w-40 rounded-lg"
          />
          <div className="flex justify-center">
            <ConfirmClaimForm token={t!} />
          </div>
        </>
      ) : (
        <p className="text-zinc-600">
          This link has expired or isn’t complete. Find the photo on your Race Story again and tap
          “That’s me”.{' '}
          <Link href="/" className="underline hover:text-brand">
            Back to LapSnap
          </Link>
        </p>
      )}
    </article>
  );
}
