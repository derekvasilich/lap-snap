import { notFound, redirect } from 'next/navigation';
import { safeNextPath } from '@/lib/auth/oidc';
import { devLoginEnabled, startSession } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { upsertUser } from '@/lib/photographer';

async function devLogin(form: FormData) {
  'use server';
  if (!devLoginEnabled()) notFound();
  const email = String(form.get('email') ?? '')
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) redirect('/auth/dev?error=email');
  const userId = await upsertUser(getDb(), { sub: `dev:${email}`, email, name: null });
  await startSession(userId);
  redirect(safeNextPath(String(form.get('next') ?? '')));
}

export default async function DevLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  if (!devLoginEnabled()) notFound();
  const { next, error } = await searchParams;
  return (
    <div className="mx-auto max-w-sm space-y-4 py-8">
      <h1 className="text-2xl font-black">Development sign-in</h1>
      <p className="text-sm text-zinc-600">
        Local only: no password. In AWS, sign-in goes through Cognito.
      </p>
      <form action={devLogin} className="space-y-3">
        <input type="hidden" name="next" value={safeNextPath(next)} />
        <input
          type="email"
          name="email"
          required
          autoFocus
          placeholder="you@example.com"
          aria-label="Email"
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-brand"
        />
        {error && <p className="text-sm text-rose-600">Enter a valid email address.</p>}
        <button
          type="submit"
          className="w-full rounded-lg bg-brand py-2 font-semibold text-white hover:bg-brand-dark"
        >
          Sign in
        </button>
      </form>
    </div>
  );
}
