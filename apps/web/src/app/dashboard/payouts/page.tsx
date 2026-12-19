import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ExternalLink } from '@/components/external-link';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { formatPrice } from '@/lib/format';
import { getPayoutsDashboard, type PayoutsDashboard } from '@/lib/payouts';
import { getProfile } from '@/lib/photographer';
import { centsToDollars } from '@/lib/schemas';
import { paymentsEnabled } from '@/lib/stripe';
import { PayoutSettingsForm } from './settings-form';

export const metadata: Metadata = { title: 'Payouts' };

/** Payout days are calendar days (UTC midnight); sales are moments, shown in Eastern time. */
const payoutDay = (date: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
const shortDate = (date: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'America/Toronto',
  }).format(date);

const ERRORS: Record<string, string> = {
  off: 'Payments aren’t set up on this server yet.',
  connect: 'We couldn’t reach Stripe. Please try again in a minute.',
  dashboard: 'We couldn’t open your Stripe dashboard. Please try again in a minute.',
};

const STATUS_LABELS: Record<string, string> = {
  pending: 'Sending',
  in_transit: 'Sending',
  paid: 'Sent to Stripe',
  failed: 'Failed',
};

function StripeCard({ data }: { data: PayoutsDashboard }) {
  const money = (cents: number) => formatPrice(cents, data.currency);
  const waiting = data.availableCents + data.onHoldCents;
  if (data.status === 'ready') {
    return (
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
        <div>
          <h2 className="font-bold text-emerald-900">✓ Payouts are on</h2>
          <p className="text-sm text-emerald-900/80">
            We send your sales to your Stripe account, and Stripe deposits them in your bank.
          </p>
        </div>
        <ExternalLink
          href="/dashboard/payouts/stripe"
          className="rounded-lg border border-emerald-700 px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-100"
        >
          Stripe dashboard
        </ExternalLink>
      </section>
    );
  }
  return (
    <section className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-5">
      <h2 className="text-lg font-bold">
        {data.status === 'none' ? 'Connect Stripe to get paid' : 'Stripe needs a few more details'}
      </h2>
      <p className="text-sm text-zinc-700">
        {data.status === 'none'
          ? 'LapSnap pays you through Stripe, straight to your bank account. Setup takes a few minutes on Stripe’s site: have your banking details and photo ID handy.'
          : 'Stripe can’t pay you until you finish setting up your account.'}
        {waiting > 0 && (
          <>
            {' '}
            <strong>{money(waiting)} is waiting for you.</strong> We hold it until you’re set up.
          </>
        )}
      </p>
      <a
        href="/dashboard/payouts/connect"
        className="inline-block rounded-lg bg-brand px-5 py-2 font-semibold text-white hover:bg-brand-dark"
      >
        {data.status === 'none' ? 'Connect with Stripe' : 'Continue Stripe setup'}
      </a>
      <p className="text-xs text-zinc-500">
        Payouts, refunds and chargebacks work as set out in the{' '}
        <Link href="/terms/photographers" className="underline hover:text-ink">
          photographer terms
        </Link>
        .
      </p>
    </section>
  );
}

export default async function PayoutsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; from?: string }>;
}) {
  const user = await requireUser('/dashboard/payouts');
  const db = getDb();
  if (!(await getProfile(db, user.id))) redirect('/dashboard/profile');
  const data = await getPayoutsDashboard(db, user.id);
  const { error, from } = await searchParams;
  const money = (cents: number) => formatPrice(cents, data.currency);
  const minimum = money(data.settings.minimumCents);

  let nextPayout: string;
  if (data.status !== 'ready') nextPayout = 'Once you connect Stripe';
  else if (data.availableCents >= data.settings.minimumCents) {
    nextPayout =
      data.settings.schedule === 'threshold'
        ? 'In the next daily payout'
        : `Next payout: ${payoutDay(data.nextPayoutDay)}`;
  } else nextPayout = `Paid out once it reaches ${minimum}`;

  return (
    <div className="max-w-4xl space-y-8">
      <div>
        <h1 className="text-3xl font-black">Payouts</h1>
        <p className="mt-1 text-zinc-600">
          You keep 100% of your prices. Buyers pay LapSnap’s service fee.
        </p>
      </div>

      {error && ERRORS[error] && (
        <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{ERRORS[error]}</p>
      )}
      {from === 'stripe' && data.status === 'ready' && (
        <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
          You’re all set: your next payout goes to your Stripe account.
        </p>
      )}
      {!paymentsEnabled() && (
        <p className="rounded-lg bg-zinc-100 p-3 text-sm text-zinc-600">
          Payments aren’t set up on this server, so Stripe can’t be connected here.
        </p>
      )}

      <StripeCard data={data} />

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <div className="text-sm text-zinc-500">Ready to pay out</div>
          <div className="mt-1 text-3xl font-black">{money(Math.max(data.availableCents, 0))}</div>
          <div className="mt-1 text-sm text-zinc-600">{nextPayout}</div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <div className="text-sm text-zinc-500">On hold</div>
          <div className="mt-1 text-3xl font-black">{money(data.onHoldCents)}</div>
          <div className="mt-1 text-sm text-zinc-600">
            Sales are ready to pay out {data.holdDays} days after purchase.
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <div className="text-sm text-zinc-500">Paid out so far</div>
          <div className="mt-1 text-3xl font-black">{money(data.paidOutCents)}</div>
          {data.inFlightCents > 0 && (
            <div className="mt-1 text-sm text-zinc-600">{money(data.inFlightCents)} on its way</div>
          )}
        </div>
      </section>

      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5">
        <h2 className="text-lg font-bold">Payout schedule</h2>
        <PayoutSettingsForm
          schedule={data.settings.schedule}
          minimum={centsToDollars(data.settings.minimumCents)}
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Payouts</h2>
        {data.history.length === 0 ? (
          <p className="text-sm text-zinc-500">No payouts yet.</p>
        ) : (
          <table className="w-full overflow-hidden rounded-xl border border-zinc-200 bg-white text-sm">
            <thead className="bg-zinc-50 text-left text-zinc-500">
              <tr>
                <th className="px-4 py-2 font-medium">Date</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {data.history.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-2">{shortDate(p.paidAt ?? p.createdAt)}</td>
                  <td className="px-4 py-2">
                    <span className={p.status === 'failed' ? 'text-rose-700' : ''}>
                      {STATUS_LABELS[p.status]}
                    </span>
                    {p.status === 'failed' && p.failureReason && (
                      <span className="block text-xs text-zinc-500">
                        {p.failureReason} · We’ll try again.
                      </span>
                    )}
                  </td>
                  <td className="tabular px-4 py-2 text-right font-semibold">
                    {formatPrice(p.amountCents, p.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Recent sales</h2>
        {data.sales.length === 0 ? (
          <p className="text-sm text-zinc-500">No sales yet.</p>
        ) : (
          <table className="w-full overflow-hidden rounded-xl border border-zinc-200 bg-white text-sm">
            <thead className="bg-zinc-50 text-left text-zinc-500">
              <tr>
                <th className="px-4 py-2 font-medium">Date</th>
                <th className="px-4 py-2 font-medium">Sale</th>
                <th className="px-4 py-2 text-right font-medium">You get</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {data.sales.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2">{shortDate(s.createdAt)}</td>
                  <td className="px-4 py-2">
                    {s.entryType === 'refund_debit'
                      ? 'Refund'
                      : s.entryType === 'adjustment'
                        ? (s.memo ?? 'Adjustment')
                        : `${s.photoCount} photo${s.photoCount === 1 ? '' : 's'}`}
                    {s.eventName && <span className="text-zinc-500"> · {s.eventName}</span>}
                    {s.availableAt && (
                      <span className="block text-xs text-zinc-500">
                        On hold until {shortDate(s.availableAt)}
                      </span>
                    )}
                  </td>
                  <td
                    className={`tabular px-4 py-2 text-right font-semibold ${
                      s.amountCents < 0 ? 'text-rose-700' : ''
                    }`}
                  >
                    {formatPrice(s.amountCents, s.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
