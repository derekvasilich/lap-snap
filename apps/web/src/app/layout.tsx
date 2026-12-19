import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { SearchBox } from '@/components/search-box';
import { getCurrentUser } from '@/lib/auth/session';
import { readCart } from '@/lib/cart';
import { visitorRegion } from '@/lib/region';
import { routes } from '@/lib/routes';
import { RegionPicker } from '@/components/region-picker';
import '@aws-amplify/ui-react/styles.css';
import './globals.css';

// Every page reads live results and photos from the database.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'LapSnap — race photos tied to your results', template: '%s · LapSnap' },
  description:
    'Find your cycling race photos by plate number or name, lap by lap, with your position and gaps at the moment each photo was taken.',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  const cartCount = (await readCart()).length;
  const region = await visitorRegion();
  return (
    <html lang="en-CA">
      <body className="flex min-h-screen flex-col">
        <header className="border-b border-zinc-200 bg-white">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3">
            <Link href="/" className="text-xl font-black tracking-tight">
              Lap<span className="text-brand">Snap</span>
            </Link>
            <nav className="hidden gap-4 text-sm font-medium text-zinc-600 sm:flex">
              <Link href="/events" className="hover:text-ink">
                Events
              </Link>
            </nav>
            {/* Phones: region and search get their own full-width row under the logo. */}
            <div className="order-last flex w-full items-center gap-2 sm:order-none sm:ml-auto sm:w-auto sm:max-w-md sm:flex-1">
              <RegionPicker current={region.key} />
              <div className="min-w-0 flex-1">
                <SearchBox placeholder="Plate # or name" compact />
              </div>
            </div>
            <div className="ml-auto flex items-center gap-4 text-sm font-medium text-zinc-700 sm:ml-0">
              <Link href="/cart" className="whitespace-nowrap hover:text-ink">
                Cart
                {cartCount > 0 && (
                  <span className="tabular ml-1 rounded-full bg-brand px-2 py-0.5 text-xs text-white">
                    {cartCount}
                  </span>
                )}
              </Link>
              {user ? (
                <>
                  <Link href="/dashboard" className="hover:text-ink">
                    Dashboard
                  </Link>
                  <form action="/logout" method="post">
                    <button type="submit" className="text-zinc-500 hover:text-ink">
                      Sign out
                    </button>
                  </form>
                </>
              ) : (
                <Link href={routes.photographers()} className="whitespace-nowrap hover:text-ink">
                  For photographers
                </Link>
              )}
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
        <footer className="border-t border-zinc-200 bg-white text-sm text-zinc-500">
          <div className="mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-2 px-4 py-6">
            <span>© {new Date().getFullYear()} LapSnap</span>
            <span>Photos belong to their photographers.</span>
            <Link href="/downloads" className="hover:text-ink">
              Lost your download link?
            </Link>
            <Link href="/refunds" className="hover:text-ink">
              Refund policy
            </Link>
            <Link href="/terms/photographers" className="hover:text-ink">
              Photographer terms
            </Link>
            <Link href="/privacy" className="hover:text-ink">
              Privacy policy
            </Link>
          </div>
        </footer>
      </body>
    </html>
  );
}
