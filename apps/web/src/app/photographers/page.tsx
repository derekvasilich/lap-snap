import type { Metadata } from 'next';
import Link from 'next/link';
import { DEFAULT_FEE_SCHEDULE, MIN_PAYOUT_CENTS, PAYOUT_HOLD_DAYS } from '@lapsnap/core';
import { routes } from '@/lib/routes';

export const metadata: Metadata = {
  title: 'LapSnap for photographers',
  description:
    'Sell your race photos on LapSnap. Keep 100% of your price, tag a race in minutes, and let riders find every photo of themselves from the results.',
};

const fee = `${DEFAULT_FEE_SCHEDULE.pctBps / 100}% + $${(DEFAULT_FEE_SCHEDULE.fixedCents / 100).toFixed(2)}`;
const signUp = `/login?next=${encodeURIComponent('/dashboard')}`;

const FEATURES = [
  {
    title: 'You set $10, you get $10',
    body: `You keep 100% of the price you set. Buyers pay a small LapSnap service fee (${fee} per order) on top, which covers card processing and LapSnap. No monthly fee, no setup cost.`,
  },
  {
    title: 'Tag a race in minutes, not evenings',
    body: 'LapSnap reads number plates, including on jerseys, and matches riders by their kit. You check its work with the keyboard: “Could be” suggestions, type-ahead on the start list, and a “Needs a tag” filter for what’s left.',
  },
  {
    title: 'Riders find every photo of themselves',
    body: 'Your photos are tied to the race results. Each rider gets a Race Story with your photos lap by lap, with their position and gap at that moment, so they see more of your photos and buy more.',
  },
  {
    title: 'Your name on everything',
    body: 'Your name is on the watermark, the photo page, every share card riders post, and their receipt. You keep the copyright, and your own gallery link shows only your photos.',
  },
  {
    title: 'Your prices, your rules',
    body: 'Set a single-photo price and package deals like 5 for $35. Choose whether each gallery also appears on the shared event pages with other photographers.',
  },
  {
    title: 'Paid to your bank',
    body: `Payouts go through Stripe. Each sale clears after ${PAYOUT_HOLD_DAYS} days, then you’re paid weekly, monthly or when you reach your minimum (from $${MIN_PAYOUT_CENTS / 100}). LapSnap handles refunds and card disputes.`,
  },
];

const STEPS = [
  'Create your profile and set your default prices.',
  'Add the event: paste a Zone4, racetiming.ca or CrossMgr results link and pick the waves you shot.',
  'Upload straight from your browser. LapSnap makes watermarked previews and starts tagging.',
  'Review the tags, fix the few it missed, and publish.',
];

const FAQ = [
  {
    q: 'What does it cost?',
    a: `Nothing for you. Buyers pay the service fee (${fee} per order) and tax at checkout.`,
  },
  {
    q: 'Do I need media accreditation?',
    a: 'At events that require it, such as O-Cups, yes: it’s your responsibility, and LapSnap asks you to confirm it when you set up the gallery.',
  },
  {
    q: 'Who deals with refunds?',
    a: 'LapSnap does. The photographer terms explain how a refunded sale affects your balance; you never lose more than the sale earned.',
  },
  {
    q: 'What about races without results online?',
    a: 'Riders can still find you through your gallery link. Results from other timing systems are coming.',
  },
];

export default function PhotographersPage() {
  return (
    <div className="space-y-16">
      <section className="rounded-2xl bg-ink px-6 py-12 text-white sm:px-10">
        <p className="text-sm font-semibold uppercase tracking-wide text-brand">
          LapSnap for photographers
        </p>
        <h1 className="mt-2 max-w-3xl text-4xl font-black leading-tight sm:text-5xl">
          Sell more race photos. <span className="text-brand">Keep every dollar</span> of your
          price.
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-zinc-300">
          Upload a race and LapSnap tags the riders, ties every photo to the results, and puts it in
          front of the riders in it.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-4">
          <a
            href={signUp}
            className="rounded-lg bg-brand px-6 py-3 font-semibold text-white hover:bg-brand-dark"
          >
            Start selling, free
          </a>
          <a href={signUp} className="text-sm text-zinc-300 underline hover:text-white">
            Already on LapSnap? Sign in
          </a>
        </div>
      </section>

      <section className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f) => (
          <div key={f.title} className="rounded-xl border border-zinc-200 bg-white p-5">
            <h2 className="text-lg font-bold">{f.title}</h2>
            <p className="mt-2 text-sm text-zinc-600">{f.body}</p>
          </div>
        ))}
      </section>

      <section className="grid gap-8 lg:grid-cols-2">
        <div>
          <h2 className="text-2xl font-bold">From memory card to sales</h2>
          <ol className="mt-6 space-y-4">
            {STEPS.map((step, i) => (
              <li key={step} className="flex gap-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-black text-white">
                  {i + 1}
                </span>
                <span className="pt-1 text-zinc-700">{step}</span>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h2 className="text-2xl font-bold">Questions</h2>
          <dl className="mt-6 space-y-4">
            {FAQ.map((item) => (
              <div key={item.q}>
                <dt className="font-semibold">{item.q}</dt>
                <dd className="mt-1 text-sm text-zinc-600">{item.a}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-6 text-sm text-zinc-500">
            Read the{' '}
            <Link href={routes.photographerTerms()} className="underline hover:text-brand">
              photographer terms
            </Link>
            .
          </p>
        </div>
      </section>

      <section className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-zinc-200 bg-white p-6 sm:flex-row sm:items-center sm:p-8">
        <div>
          <h2 className="text-xl font-bold">Shooting a race soon?</h2>
          <p className="mt-1 text-zinc-600">
            Set up your profile now; it takes a couple of minutes.
          </p>
        </div>
        <a
          href={signUp}
          className="whitespace-nowrap rounded-lg bg-brand px-5 py-3 font-semibold text-white hover:bg-brand-dark"
        >
          Start selling, free
        </a>
      </section>
    </div>
  );
}
