import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CognitoAuthenticator } from '@/components/auth/cognito-authenticator';
import { oidcConfigFromEnv, safeNextPath } from '@/lib/auth/oidc';
import { devLoginEnabled, getCurrentUser } from '@/lib/auth/session';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === 'string' ? params.next : null);
  const config = oidcConfigFromEnv();

  if (!config) {
    if (devLoginEnabled()) redirect(`/auth/dev?next=${encodeURIComponent(next)}`);
    return (
      <p className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
        Sign-in is not configured. Please try again later.
      </p>
    );
  }

  if (await getCurrentUser()) redirect(next);

  const issuer = new URL(config.issuer);
  const userPoolId = issuer.pathname.slice(1);
  const region = issuer.hostname.split('.')[1];
  if (!userPoolId || !region) throw new Error('COGNITO_ISSUER is not a valid Cognito issuer URL');

  return (
    <div className="mx-auto grid min-h-[min(760px,calc(100vh-12rem))] max-w-6xl overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-sm lg:grid-cols-[0.9fr_1.1fr]">
      <aside className="relative hidden overflow-hidden bg-ink px-10 py-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-32 -top-32 h-96 w-96 rounded-full bg-brand/25 blur-3xl" />
        <div className="absolute -bottom-40 -left-32 h-96 w-96 rounded-full bg-sky-400/10 blur-3xl" />
        <Link href="/" className="relative text-2xl font-black tracking-tight">
          Lap<span className="text-brand">Snap</span>
        </Link>
        <div className="relative max-w-md">
          <p className="text-sm font-bold uppercase tracking-[0.22em] text-rose-300">
            Every lap. Every frame.
          </p>
          <h1 className="mt-5 text-5xl font-black leading-[1.05]">
            Your race,
            <br />
            remembered.
          </h1>
          <p className="mt-6 max-w-sm text-lg leading-relaxed text-zinc-300">
            Photos connected to your results, so the moments that mattered are easy to find.
          </p>
          <div className="mt-10 grid grid-cols-3 gap-3 text-center">
            {[
              ['01', 'Find your photos'],
              ['02', 'Relive each lap'],
              ['03', 'Share the story'],
            ].map(([number, label]) => (
              <div key={number} className="rounded-xl border border-white/10 bg-white/5 p-3">
                <span className="block text-lg font-black text-rose-300">{number}</span>
                <span className="mt-1 block text-xs leading-snug text-zinc-300">{label}</span>
              </div>
            ))}
          </div>
        </div>
        <p className="relative text-sm text-zinc-400">Made for the people who make race day.</p>
      </aside>

      <section className="px-5 py-8 sm:px-10 sm:py-12">
        <div className="mx-auto max-w-md">
          <Link href="/" className="text-xl font-black tracking-tight lg:hidden">
            Lap<span className="text-brand">Snap</span>
          </Link>
          <p className="mt-8 text-sm font-bold uppercase tracking-[0.18em] text-brand lg:mt-2">
            Photographer account
          </p>
          <h2 className="mt-2 text-3xl font-black tracking-tight text-ink">
            Welcome to your pit lane.
          </h2>
          <p className="mt-2 mb-7 text-sm leading-relaxed text-zinc-600">
            Sign in or create an account to publish race galleries and share your work.
          </p>
          <CognitoAuthenticator
            userPoolId={userPoolId}
            userPoolClientId={config.clientId}
            next={next}
          />
          <p className="mt-6 text-center text-xs leading-relaxed text-zinc-500">
            Your account is protected with multi-factor authentication. By continuing, you agree to
            our{' '}
            <Link href="/terms/photographers" className="underline underline-offset-2">
              photographer terms
            </Link>{' '}
            and{' '}
            <Link href="/privacy" className="underline underline-offset-2">
              privacy policy
            </Link>
            .
          </p>
        </div>
      </section>
    </div>
  );
}
