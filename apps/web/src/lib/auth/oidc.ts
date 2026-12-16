/**
 * Sign-in with Cognito managed login: OpenID Connect authorization code flow with PKCE.
 * Public client (no secret): the browser never sees tokens; the server exchanges the code.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface OidcConfig {
  /** https://cognito-idp.<region>.amazonaws.com/<userPoolId> */
  issuer: string;
  clientId: string;
  /** Managed login domain, e.g. https://lapsnap-dev.auth.ca-central-1.amazoncognito.com */
  domain: string;
  /** This app's public origin, e.g. https://lapsnap.ca */
  appUrl: string;
}

export function oidcConfigFromEnv(env: Record<string, string | undefined> = process.env) {
  const { COGNITO_ISSUER, COGNITO_CLIENT_ID, COGNITO_DOMAIN, APP_URL } = env;
  if (!COGNITO_ISSUER || !COGNITO_CLIENT_ID || !COGNITO_DOMAIN || !APP_URL) return null;
  return {
    issuer: COGNITO_ISSUER,
    clientId: COGNITO_CLIENT_ID,
    domain: COGNITO_DOMAIN.replace(/\/$/, ''),
    appUrl: APP_URL.replace(/\/$/, ''),
  } satisfies OidcConfig;
}

export const redirectUri = (config: OidcConfig) => `${config.appUrl}/auth/callback`;

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export interface AuthorizeRequest {
  url: string;
  /** Kept server-side (in a short-lived signed cookie) until the callback. */
  state: string;
  nonce: string;
  codeVerifier: string;
}

export async function buildAuthorizeRequest(config: OidcConfig): Promise<AuthorizeRequest> {
  const state = randomToken();
  const nonce = randomToken();
  const codeVerifier = randomToken();
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))),
  );
  const url = new URL(`${config.domain}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: redirectUri(config),
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return { url: url.toString(), state, nonce, codeVerifier };
}

export interface VerifiedIdentity {
  sub: string;
  email: string;
  name: string | null;
}

export class AuthError extends Error {
  override name = 'AuthError';
}

const jwksCache = new Map<string, JWTVerifyGetKey>();
const remoteJwks = (issuer: string) => {
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    jwksCache.set(issuer, jwks);
  }
  return jwks;
};

export async function verifyIdToken(
  idToken: string,
  config: OidcConfig,
  expectedNonce: string,
  jwks: JWTVerifyGetKey = remoteJwks(config.issuer),
): Promise<VerifiedIdentity> {
  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, jwks, {
      issuer: config.issuer,
      audience: config.clientId,
      algorithms: ['RS256'],
    }));
  } catch (err) {
    throw new AuthError(`Invalid ID token: ${(err as Error).message}`);
  }
  if (payload.token_use !== 'id') throw new AuthError('Not an ID token');
  if (payload.nonce !== expectedNonce) throw new AuthError('Nonce mismatch');
  if (typeof payload.email !== 'string' || payload.email_verified !== true) {
    throw new AuthError('A verified email address is required');
  }
  return {
    sub: payload.sub!,
    email: payload.email,
    name: typeof payload.name === 'string' ? payload.name : null,
  };
}

/** Exchange the authorization code for tokens and return the verified identity. */
export async function completeSignIn(
  config: OidcConfig,
  params: { code: string; codeVerifier: string; nonce: string },
  { fetchImpl = fetch, jwks }: { fetchImpl?: typeof fetch; jwks?: JWTVerifyGetKey } = {},
): Promise<VerifiedIdentity> {
  const res = await fetchImpl(`${config.domain}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: config.clientId,
      code: params.code,
      redirect_uri: redirectUri(config),
      code_verifier: params.codeVerifier,
    }),
  });
  if (!res.ok) throw new AuthError(`Token exchange failed (HTTP ${res.status})`);
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new AuthError('Token response has no ID token');
  return verifyIdToken(body.id_token, config, params.nonce, jwks);
}

export function logoutUrl(config: OidcConfig): string {
  const url = new URL(`${config.domain}/logout`);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    logout_uri: config.appUrl,
  }).toString();
  return url.toString();
}

/** Only allow redirects back into this app ("/dashboard"), never to another site. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return '/dashboard';
  }
  return next;
}
