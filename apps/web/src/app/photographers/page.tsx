import type { Metadata } from 'next';
import Link from 'next/link';
import { DEFAULT_FEE_SCHEDULE, MIN_PAYOUT_CENTS, PAYOUT_HOLD_DAYS } from '@lapsnap/core';
import { KIT_RETENTION_DAYS } from '@/lib/policies';
import { routes } from '@/lib/routes';

export const metadata: Metadata = {
  title: 'LapSnap for photographers',
  description:
    'Sell your race photos on LapSnap. Your photos sit next to each rider’s result, go up the same day, and you keep 100% of your price.',
};

const fee = `${DEFAULT_FEE_SCHEDULE.pctBps / 100}% + $${(DEFAULT_FEE_SCHEDULE.fixedCents / 100).toFixed(2)}`;
const signUp = `/login?next=${encodeURIComponent('/dashboard')}`;

/**
 * Why riders buy more. Deliberately no sales-lift figures: we only publish numbers we've
 * measured on LapSnap (a performance claim has to be backed by tests before it's made).
 */
const REASONS = [
  {
    title: 'Right where riders already look',
    body: 'Every rider checks the results. Your photos sit next to their name and time, so nobody has to find your gallery link on Instagram or scroll through 1,500 photos looking for themselves.',
  },
  {
    title: 'Publish tonight, not next week',
    body: 'Riders share their race the same day. Tagging takes minutes, so your photos can be up that evening, while the race is still fresh and before they’ve posted a phone selfie instead.',
  },
  {
    title: 'Every lap, so more photos per order',
    body: 'Each rider’s Race Story shows your photos lap by lap, with their position at that moment. The start, the run-up and the final sprint, in order, make a package an easy yes.',
  },
];

const FEATURES = [
  {
    title: 'You set $10, you get $10',
    body: `You keep 100% of the price you set. Buyers pay a small LapSnap service fee (${fee} per order) on top, which covers card processing and LapSnap. No monthly fee, no setup cost.`,
  },
  {
    title: 'Tag a race in minutes, not evenings',
    body: 'LapSnap reads number plates, including on jerseys, and matches riders by their kit. You check its work with the keyboard: “Could be” suggestions, type-ahead on the start list, and a “Needs a tag” filter for what’s left. No face scanning, ever. Not of adults, not of kids.',
  },
  {
    title: 'Easy to buy on a phone',
    body: 'Riders buy in a few taps on Stripe’s secure checkout, save photos straight to their phone or download them all at once, and get a receipt with your name on it.',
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
  'Add the event: paste a Zone4, racetiming.ca, Timer Al or CrossMgr results link (or upload a Webscorer or spreadsheet file) and pick the waves you shot.',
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
    q: 'Does LapSnap use face recognition?',
    a: `No. It finds riders by their number plate, the race timing and what they’re wearing, never their face. Kit matching is never used on youth races, and its data is deleted ${KIT_RETENTION_DAYS} days after you publish.`,
  },
  {
    q: 'What about other timing systems?',
    a: 'Upload the results file instead: a Webscorer download, another timer’s export or a spreadsheet with bib, name and lap columns. With no results at all, riders can still find you through your gallery link.',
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
          Upload a race and LapSnap tags the riders and puts your photos next to their results, the
          same day, where every rider already looks.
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

      <section>
        <h2 className="text-2xl font-bold">Why riders buy more on LapSnap</h2>
        <div className="mt-6 grid gap-8 md:grid-cols-3">
          {REASONS.map((r, i) => (
            <div key={r.title} className="border-l-4 border-brand pl-4">
              <p className="text-sm font-black text-brand">{i + 1}</p>
              <h3 className="mt-1 text-xl font-bold">{r.title}</h3>
              <p className="mt-2 text-zinc-600">{r.body}</p>
            </div>
          ))}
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
            </Link>{' '}
            and our{' '}
            <Link href={routes.photographerTips()} className="underline hover:text-brand">
              tips for better tagging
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
