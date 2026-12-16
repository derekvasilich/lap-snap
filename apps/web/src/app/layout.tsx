import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { SearchBox } from '@/components/search-box';
import './globals.css';

// Every page reads live results and photos from the database.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'LapSnap — race photos tied to your results', template: '%s · LapSnap' },
  description:
    'Find your cycling race photos by plate number or name, lap by lap, with your position and gaps at the moment each photo was taken.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-CA">
      <body className="flex min-h-screen flex-col">
        <header className="border-b border-zinc-200 bg-white">
          <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
            <Link href="/" className="text-xl font-black tracking-tight">
              Lap<span className="text-brand">Snap</span>
            </Link>
            <nav className="hidden gap-4 text-sm font-medium text-zinc-600 sm:flex">
              <Link href="/events" className="hover:text-ink">
                Events
              </Link>
            </nav>
            <div className="ml-auto w-full max-w-xs">
              <SearchBox placeholder="Plate # or name" compact />
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
        <footer className="border-t border-zinc-200 bg-white text-sm text-zinc-500">
          <div className="mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-2 px-4 py-6">
            <span>© {new Date().getFullYear()} LapSnap</span>
            <span>Photos belong to their photographers.</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
