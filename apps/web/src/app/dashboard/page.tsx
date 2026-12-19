import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { formatEventDate, formatPrice } from '@/lib/format';
import { getPayoutsDashboard } from '@/lib/payouts';
import { getProfile, listMyGalleries, termsCurrent } from '@/lib/photographer';
import { routes } from '@/lib/routes';
import { GALLERY_STATE_LABELS } from '@/lib/format';

export const metadata: Metadata = { title: 'Dashboard' };

export default async function DashboardPage() {
  const user = await requireUser('/dashboard');
  const db = getDb();
  const profile = await getProfile(db, user.id);
  if (!profile) redirect('/dashboard/profile?welcome=1');
  if (!termsCurrent(profile)) redirect('/dashboard/profile?terms=1');
  const list = await listMyGalleries(db, user.id);
  const payouts = await getPayoutsDashboard(db, user.id);
  const waiting = payouts.availableCents + payouts.onHoldCents;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black">Hi, {profile.displayName}</h1>
          <p className="text-zinc-600">
            Your public page:{' '}
            <Link href={routes.photographer(profile.slug)} className="text-brand hover:underline">
              /p/{profile.slug}
            </Link>
          </p>
        </div>
        <Link
          href="/dashboard/galleries/new"
          className="rounded-lg bg-brand px-5 py-2 font-semibold text-white hover:bg-brand-dark"
        >
          + New gallery
        </Link>
      </div>

      {payouts.status !== 'ready' && waiting > 0 && (
        <Link
          href="/dashboard/payouts"
          className="block rounded-xl border border-amber-300 bg-amber-50 p-4 hover:border-amber-400"
        >
          <span className="font-semibold">
            You’ve made {formatPrice(waiting, payouts.currency)} in sales.
          </span>{' '}
          Connect Stripe to get paid →
        </Link>
      )}

      {list.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-8 text-center">
          <p className="font-semibold">No galleries yet</p>
          <p className="mt-1 text-sm text-zinc-600">
            Create one for any race: pick the event, paste its Zone4, racetiming.ca, Timer Al or
            CrossMgr results link, or upload a results file from Webscorer or a spreadsheet.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
          {list.map((g) => (
            <li key={g.id}>
              <Link
                href={`/dashboard/galleries/${g.id}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-zinc-50"
              >
                <span className="font-semibold">{g.title ?? g.eventName}</span>
                <span className="text-sm text-zinc-500">
                  {g.title && `${g.eventName} · `}
                  {formatEventDate(g.startsOn)}
                </span>
                <span className="ml-auto text-sm text-zinc-600">
                  {g.photoCount} photos ·{' '}
                  <span className={g.state === 'published' ? 'font-semibold text-emerald-700' : ''}>
                    {GALLERY_STATE_LABELS[g.state] ?? g.state}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
