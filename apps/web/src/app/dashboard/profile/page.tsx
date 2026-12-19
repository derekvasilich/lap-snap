import type { Metadata } from 'next';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { getProfile, termsCurrent } from '@/lib/photographer';
import { ProfileForm } from './profile-form';

export const metadata: Metadata = { title: 'Your profile' };

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ welcome?: string; terms?: string }>;
}) {
  const user = await requireUser('/dashboard/profile');
  const profile = await getProfile(getDb(), user.id);
  const { welcome, terms } = await searchParams;
  const agreed = profile && termsCurrent(profile) && profile.termsAcceptedAt;
  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-3xl font-black">
          {profile ? 'Your profile' : 'Set up your photographer profile'}
        </h1>
        {profile && !agreed && (
          <p role="note" className="mt-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-950">
            {terms
              ? 'We’ve updated the photographer terms. Read them and agree below to keep using your dashboard.'
              : 'Agree to the updated photographer terms below to keep creating and publishing galleries.'}
          </p>
        )}
        {(welcome || !profile) && (
          <p className="mt-1 text-zinc-600">
            Racers see this on your public page and next to every photo you sell.
          </p>
        )}
      </div>
      <ProfileForm
        profile={
          profile && {
            displayName: profile.displayName,
            slug: profile.slug,
            bio: profile.bio,
            homeRegion: profile.homeRegion,
            disciplines: profile.disciplines,
            instagramUrl: profile.instagramUrl,
            websiteUrl: profile.websiteUrl,
            defaultSinglePriceCents: profile.defaultSinglePriceCents,
          }
        }
        suggestedName={user.displayName ?? ''}
        termsAgreedOn={
          agreed
            ? agreed.toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' })
            : null
        }
      />
    </div>
  );
}
