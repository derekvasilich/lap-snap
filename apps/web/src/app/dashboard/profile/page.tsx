import type { Metadata } from 'next';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { getProfile } from '@/lib/photographer';
import { ProfileForm } from './profile-form';

export const metadata: Metadata = { title: 'Your profile' };

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ welcome?: string }>;
}) {
  const user = await requireUser('/dashboard/profile');
  const profile = await getProfile(getDb(), user.id);
  const { welcome } = await searchParams;
  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-3xl font-black">
          {profile ? 'Your profile' : 'Set up your photographer profile'}
        </h1>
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
      />
    </div>
  );
}
