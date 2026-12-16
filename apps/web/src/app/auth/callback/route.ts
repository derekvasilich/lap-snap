import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { AuthError, completeSignIn, oidcConfigFromEnv } from '@/lib/auth/oidc';
import { sessionSecret, startSession } from '@/lib/auth/session';
import { SIGN_IN_COOKIE, verifyTransaction } from '@/lib/auth/session-token';
import { getDb } from '@/lib/db';
import { upsertUser } from '@/lib/photographer';

/** Cognito redirects here with ?code&state after sign-in. */
export async function GET(request: NextRequest) {
  const config = oidcConfigFromEnv();
  if (!config) return new NextResponse('Sign-in is not configured', { status: 503 });
  const params = request.nextUrl.searchParams;
  const jar = await cookies();
  const tx = await verifyTransaction(jar.get(SIGN_IN_COOKIE)?.value, sessionSecret());
  jar.delete(SIGN_IN_COOKIE);

  const fail = (message: string) =>
    new NextResponse(`Sign-in failed: ${message}. Please try again.`, {
      status: 400,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  if (params.get('error')) return fail(params.get('error_description') ?? 'cancelled');
  const code = params.get('code');
  if (!tx || !code || params.get('state') !== tx.state) return fail('the sign-in link expired');

  try {
    const identity = await completeSignIn(config, {
      code,
      codeVerifier: tx.codeVerifier,
      nonce: tx.nonce,
    });
    await startSession(await upsertUser(getDb(), identity));
  } catch (err) {
    if (err instanceof AuthError) return fail(err.message);
    throw err;
  }
  return NextResponse.redirect(new URL(tx.next, config.appUrl));
}
