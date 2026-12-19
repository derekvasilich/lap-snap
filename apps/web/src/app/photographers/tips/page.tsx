import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { KIT_RETENTION_DAYS, SUPPORT_EMAIL } from '@/lib/policies';
import { routes, TIPS } from '@/lib/routes';

export const metadata: Metadata = { title: 'Tips for photographers' };

function Tip({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section
      id={id}
      className="scroll-mt-20 space-y-3 text-zinc-700 [&_a]:underline [&_a:hover]:text-brand [&_li]:ml-5 [&_ul]:list-disc [&_ul]:space-y-1"
    >
      <h2 className="text-xl font-bold text-ink">{title}</h2>
      {children}
    </section>
  );
}

export default function PhotographerTipsPage() {
  return (
    <article className="mx-auto max-w-2xl space-y-8">
      <header>
        <h1 className="text-3xl font-black">Tips for photographers</h1>
        <p className="mt-3 text-zinc-700">
          LapSnap tags your photos by reading plates and matching each photo’s time to the race
          timing. A few habits at the race and at upload get more of your photos tagged
          automatically, so you spend less time checking and riders find more of their photos.
        </p>
      </header>

      <Tip title="Before the race: set your camera clock">
        <ul>
          <li>
            Set your camera’s clock to the right time before you start, to the second if you can
            (sync it to your phone).
          </li>
          <li>
            Shooting with two bodies? Set both. LapSnap works out each camera’s clock on its own.
          </li>
          <li>
            A clock that’s a little off is fine: LapSnap works out how far off it is from the plates
            it reads, and you can correct it under <strong>Camera clocks</strong> in your gallery. A
            clock set to the wrong day or time zone is harder to fix.
          </li>
        </ul>
      </Tip>

      <Tip title="At the race: help it read plates">
        <ul>
          <li>
            Shoot from the side the plate is on. A plate read is the surest tag; the timing then
            confirms it.
          </li>
          <li>Head-on and three-quarter shots of riders coming toward you read best.</li>
          <li>Riders with a number on their shoulder or sleeve can be read from the side, too.</li>
          <li>
            Fast shutter speeds keep numbers sharp. A blurred plate gets a suggestion for you to
            check, not a tag.
          </li>
        </ul>
      </Tip>

      <Tip id={TIPS.captureTimes} title="At upload: keep the capture times">
        <p>
          Every photo’s capture time (the moment it was taken, saved inside the file) puts it on the
          right lap, shows the rider’s position and gap, and lets LapSnap check each plate read
          against the timing. Without it, photos aren’t on a lap and need a closer look.
        </p>
        <ul>
          <li>Upload the original JPEGs straight from your camera or card.</li>
          <li>
            Exporting from Lightroom or similar? Keep the metadata (in Lightroom: Metadata → All
            Metadata).
          </li>
          <li>
            Don’t upload copies saved from Facebook, Instagram or messaging apps, or screenshots.
            They have the capture time stripped.
          </li>
        </ul>
      </Tip>

      <Tip id={TIPS.youth} title="Youth waves: give them their own gallery">
        <p>
          LapSnap can suggest riders whose plate isn’t visible by matching the kit they wear in your
          other photos. It never does this for young riders, so it’s turned off for any gallery that
          includes a youth race, or a race that starts at the same time as one. Plate reading still
          works there.
        </p>
        <ul>
          <li>
            Shot youth and adult waves at the same event? Make one gallery for the youth waves and
            another for the rest. You can have as many galleries for an event as you like, and the
            adult gallery keeps look-alike suggestions.
          </li>
          <li>
            Some youth riders race in mixed waves whose category names don’t say so. If you know a
            gallery includes riders under 18, turn look-alike suggestions off in its settings. The{' '}
            <Link href={routes.photographerTerms()}>photographer terms</Link> ask you to.
          </li>
          <li>
            The kit data is only used for tagging that gallery, and is deleted {KIT_RETENTION_DAYS}{' '}
            days after you publish.
          </li>
        </ul>
      </Tip>

      <Tip title="Checking tags quickly">
        <ul>
          <li>
            Confident plate reads that the timing agrees with are tagged for you. Spend your time on{' '}
            <strong>Not checked</strong> and the <strong>Could be</strong> suggestions.
          </li>
          <li>
            Use the keyboard: the review screen is built so you can confirm, fix or skip a photo
            without reaching for the mouse.
          </li>
          <li>
            Tag the riders you’re sure of first. With look-alike suggestions on, each rider you tag
            helps LapSnap suggest them in your other photos.
          </li>
        </ul>
      </Tip>

      <p className="text-sm text-zinc-500">
        Got a tip of your own, or a photo LapSnap should have read? Email{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="underline hover:text-brand">
          {SUPPORT_EMAIL}
        </a>
        .
      </p>
    </article>
  );
}
