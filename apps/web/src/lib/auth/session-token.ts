/**
 * Session tokens: a signed (HS256) JWT in an HttpOnly cookie. It only carries the user id;
 * every request loads the user from the database, so deleting a user ends their sessions.
 */
import { jwtVerify, SignJWT } from 'jose';

export const SESSION_COOKIE = 'ls_session';
export const SESSION_MAX_AGE_S = 60 * 60 * 24 * 14;

export interface SessionClaims {
  userId: string;
}

function key(secret: string): Uint8Array {
  if (secret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  return new TextEncoder().encode(secret);
}

export async function signSession(
  claims: SessionClaims,
  secret: string,
  maxAgeS = SESSION_MAX_AGE_S,
): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(`${maxAgeS}s`)
    .setAudience('lapsnap-session')
    .sign(key(secret));
}

/** The session's claims, or null if the token is missing, tampered with, or expired. */
export async function verifySession(
  token: string | undefined,
  secret: string,
): Promise<SessionClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: ['HS256'],
      audience: 'lapsnap-session',
    });
    return payload.sub ? { userId: payload.sub } : null;
  } catch {
    return null;
  }
}

/** Short-lived signed state for the sign-in round trip (state, nonce, PKCE verifier, next). */
export interface SignInTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  next: string;
}

export const SIGN_IN_COOKIE = 'ls_signin';

export async function signTransaction(tx: SignInTransaction, secret: string): Promise<string> {
  return new SignJWT({ ...tx })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience('lapsnap-signin')
    .setExpirationTime('10m')
    .sign(key(secret));
}

export async function verifyTransaction(
  token: string | undefined,
  secret: string,
): Promise<SignInTransaction | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: ['HS256'],
      audience: 'lapsnap-signin',
    });
    const { state, nonce, codeVerifier, next } = payload as Partial<SignInTransaction>;
    if (!state || !nonce || !codeVerifier || !next) return null;
    return { state, nonce, codeVerifier, next };
  } catch {
    return null;
  }
}

/** A rider's "That's me", waiting for them to confirm it from their email (no account). */
export interface RiderClaim {
  email: string;
  /** The rider box in the photo. */
  riderId: string;
  /** Who they say they are in the results. */
  participantId: string;
}

/** How long a claim's confirmation link works. */
export const CLAIM_LINK_HOURS = 48;

export async function signClaim(claim: RiderClaim, secret: string): Promise<string> {
  return new SignJWT({ ...claim })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience('lapsnap-claim')
    .setExpirationTime(`${CLAIM_LINK_HOURS}h`)
    .sign(key(secret));
}

export async function verifyClaim(
  token: string | undefined,
  secret: string,
): Promise<RiderClaim | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: ['HS256'],
      audience: 'lapsnap-claim',
    });
    const { email, riderId, participantId } = payload as Partial<RiderClaim>;
    if (!email || !riderId || !participantId) return null;
    return { email, riderId, participantId };
  } catch {
    return null;
  }
}
