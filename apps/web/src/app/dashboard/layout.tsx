import Link from 'next/link';
import type { ReactNode } from 'react';
import { getCurrentUser } from '@/lib/auth/session';

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  // Each page calls requireUser(itsOwnPath) so sign-in returns to the page that was asked for.
  const user = await getCurrentUser();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4 border-b border-zinc-200 pb-4 text-sm">
        <Link href="/dashboard" className="font-bold">
          Dashboard
        </Link>
        <Link href="/dashboard/galleries/new" className="text-zinc-600 hover:text-ink">
          New gallery
        </Link>
        <Link href="/dashboard/payouts" className="text-zinc-600 hover:text-ink">
          Payouts
        </Link>
        <Link href="/dashboard/profile" className="text-zinc-600 hover:text-ink">
          Profile
        </Link>
        <span className="ml-auto text-zinc-500">{user?.email}</span>
      </div>
      {children}
    </div>
  );
}
