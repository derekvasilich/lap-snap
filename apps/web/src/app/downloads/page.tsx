import type { Metadata } from 'next';
import { LostLinkForm } from './lost-link-form';

export const metadata: Metadata = { title: 'Find your photos' };

/** "Lost your link?": buyers don't have accounts, so their download links come by email. */
export default function LostLinkPage() {
  return (
    <div className="mx-auto max-w-md space-y-6 py-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-black">Lost your download link?</h1>
        <p className="text-zinc-600">
          Enter the email you used when you paid and we&apos;ll send links to every order
          you&apos;ve made.
        </p>
      </header>
      <LostLinkForm />
    </div>
  );
}
