import 'server-only';
import { eq } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { users } from '@lapsnap/db';
import { getDb } from '../db';
import { oidcConfigFromEnv } from './oidc';
import { SESSION_COOKIE, SESSION_MAX_AGE_S, signSession, verifySession } from './session-token';

const DEV_SECRET = 'lapsnap-local-development-only-secret';

export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET is not set');
  return DEV_SECRET;
}

/**
 * Email-only sign-in for local development. Never available when Cognito is configured, and
 * in production builds only with an explicit AUTH_DEV_LOGIN=true (local `next start` testing).
 */
export function devLoginEnabled(): boolean {
  if (oidcConfigFromEnv()) return false;
  return process.env.NODE_ENV !== 'production' || process.env.AUTH_DEV_LOGIN === 'true';
}

export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' && process.env.AUTH_DEV_LOGIN !== 'true',
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

export async function startSession(userId: string): Promise<void> {
  const jar = await cookies();
  const token = await signSession({ userId }, sessionSecret());
  jar.set(SESSION_COOKIE, token, cookieOptions(SESSION_MAX_AGE_S));
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export type CurrentUser = typeof users.$inferSelect;

export async function getCurrentUser(): Promise<CurrentUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null; // signed-out visitors never need the secret
  const claims = await verifySession(token, sessionSecret());
  if (!claims) return null;
  const [user] = await getDb().select().from(users).where(eq(users.id, claims.userId));
  return user ?? null;
}

/** For pages and server actions that need a signed-in user. */
export async function requireUser(next = '/dashboard'): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return user;
}
