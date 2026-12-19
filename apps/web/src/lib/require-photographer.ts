import 'server-only';
import { redirect } from 'next/navigation';
import { requireUser } from './auth/session';
import { getDb } from './db';
import { getProfile, termsCurrent } from './photographer';

/**
 * The signed-in photographer, with a profile and the current terms agreed to; otherwise off to
 * their profile page to finish setting up (or agree to changed terms). For anything that
 * creates, publishes or gets paid.
 */
export async function requireAgreedPhotographer(next?: string) {
  const user = await requireUser(next);
  const profile = await getProfile(getDb(), user.id);
  if (!profile) redirect('/dashboard/profile');
  if (!termsCurrent(profile)) redirect('/dashboard/profile?terms=1');
  return { user, profile };
}
