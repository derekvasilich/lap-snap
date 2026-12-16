import { NextResponse, type NextRequest } from 'next/server';
import { logoutUrl, oidcConfigFromEnv } from '@/lib/auth/oidc';
import { endSession } from '@/lib/auth/session';

/** POST only, so a link or image on another site can't sign people out. */
export async function POST(request: NextRequest) {
  await endSession();
  const config = oidcConfigFromEnv();
  return NextResponse.redirect(config ? logoutUrl(config) : new URL('/', request.url), 303);
}
