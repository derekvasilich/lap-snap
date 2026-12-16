import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { buildAuthorizeRequest, oidcConfigFromEnv, safeNextPath } from '@/lib/auth/oidc';
import { cookieOptions, devLoginEnabled, sessionSecret } from '@/lib/auth/session';
import { SIGN_IN_COOKIE, signTransaction } from '@/lib/auth/session-token';

/** Start sign-in: Cognito managed login, or the local development login. */
export async function GET(request: NextRequest) {
  const next = safeNextPath(request.nextUrl.searchParams.get('next'));
  const config = oidcConfigFromEnv();
  if (config) {
    const auth = await buildAuthorizeRequest(config);
    const jar = await cookies();
    jar.set(
      SIGN_IN_COOKIE,
      await signTransaction(
        { state: auth.state, nonce: auth.nonce, codeVerifier: auth.codeVerifier, next },
        sessionSecret(),
      ),
      cookieOptions(600),
    );
    return NextResponse.redirect(auth.url);
  }
  if (devLoginEnabled()) {
    return NextResponse.redirect(
      new URL(`/auth/dev?next=${encodeURIComponent(next)}`, request.url),
    );
  }
  return new NextResponse('Sign-in is not configured', { status: 503 });
}
