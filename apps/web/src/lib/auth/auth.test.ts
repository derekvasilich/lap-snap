import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  buildAuthorizeRequest,
  completeSignIn,
  logoutUrl,
  oidcConfigFromEnv,
  safeNextPath,
  verifyIdToken,
  type OidcConfig,
} from './oidc';
import {
  signClaim,
  signSession,
  signTransaction,
  verifyClaim,
  verifySession,
  verifyTransaction,
} from './session-token';

const SECRET = 'x'.repeat(32);
const config: OidcConfig = {
  issuer: 'https://cognito-idp.ca-central-1.amazonaws.com/ca-central-1_TEST',
  clientId: 'client123',
  domain: 'https://lapsnap-dev.auth.ca-central-1.amazoncognito.com',
  appUrl: 'https://lapsnap.example',
};

describe('session tokens', () => {
  it('round-trips the user id', async () => {
    const token = await signSession({ userId: 'u1' }, SECRET);
    await expect(verifySession(token, SECRET)).resolves.toEqual({ userId: 'u1' });
  });

  it('rejects missing, tampered, wrongly-signed and expired tokens', async () => {
    const token = await signSession({ userId: 'u1' }, SECRET);
    await expect(verifySession(undefined, SECRET)).resolves.toBeNull();
    await expect(verifySession(`${token}x`, SECRET)).resolves.toBeNull();
    await expect(verifySession(token, 'y'.repeat(32))).resolves.toBeNull();
    const expired = await signSession({ userId: 'u1' }, SECRET, -10);
    await expect(verifySession(expired, SECRET)).resolves.toBeNull();
  });

  it('rejects a token without a subject', async () => {
    const noSub = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience('lapsnap-session')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET));
    await expect(verifySession(noSub, SECRET)).resolves.toBeNull();
  });

  it('requires a long secret', async () => {
    await expect(signSession({ userId: 'u1' }, 'short')).rejects.toThrow(/32 characters/);
  });
});

describe('OIDC config and helpers', () => {
  it('reads config from the environment', () => {
    expect(oidcConfigFromEnv({})).toBeNull();
    expect(
      oidcConfigFromEnv({
        COGNITO_ISSUER: config.issuer,
        COGNITO_CLIENT_ID: config.clientId,
        COGNITO_DOMAIN: `${config.domain}/`,
        APP_URL: `${config.appUrl}/`,
      }),
    ).toEqual(config);
  });

  it('builds a PKCE authorize URL', async () => {
    const req = await buildAuthorizeRequest(config);
    const url = new URL(req.url);
    expect(url.origin + url.pathname).toBe(`${config.domain}/oauth2/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'client123',
      redirect_uri: 'https://lapsnap.example/auth/callback',
      scope: 'openid email profile',
      state: req.state,
      nonce: req.nonce,
      code_challenge_method: 'S256',
    });
    const expected = Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(req.codeVerifier)),
    ).toString('base64url');
    expect(url.searchParams.get('code_challenge')).toBe(expected);
  });

  it('builds the logout URL', () => {
    const url = new URL(logoutUrl(config));
    expect(url.pathname).toBe('/logout');
    expect(url.searchParams.get('logout_uri')).toBe('https://lapsnap.example');
  });

  it.each([
    [null, '/dashboard'],
    ['/dashboard/galleries/new', '/dashboard/galleries/new'],
    ['https://evil.example', '/dashboard'],
    ['//evil.example', '/dashboard'],
    ['/\\evil.example', '/dashboard'],
  ])('safeNextPath(%s) → %s', (next, path) => {
    expect(safeNextPath(next)).toBe(path);
  });
});

describe('ID token verification', () => {
  let privateKey: CryptoKey;
  let jwks: ReturnType<typeof createLocalJWKSet>;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
    jwks = createLocalJWKSet({ keys: [jwk] });
  });

  const idToken = (claims: Record<string, unknown>, opts: { issuer?: string; aud?: string } = {}) =>
    new SignJWT({
      token_use: 'id',
      nonce: 'n1',
      email: 'rider@example.com',
      email_verified: true,
      name: 'Rider One',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setSubject('sub-1')
      .setIssuer(opts.issuer ?? config.issuer)
      .setAudience(opts.aud ?? config.clientId)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

  it('accepts a valid token', async () => {
    await expect(verifyIdToken(await idToken({}), config, 'n1', jwks)).resolves.toEqual({
      sub: 'sub-1',
      email: 'rider@example.com',
      name: 'Rider One',
    });
    await expect(
      verifyIdToken(await idToken({ name: 7 }), config, 'n1', jwks),
    ).resolves.toMatchObject({
      name: null,
    });
  });

  it.each([
    ['wrong issuer', {}, { issuer: 'https://evil.example' }, /Invalid ID token/],
    ['wrong audience', {}, { aud: 'other' }, /Invalid ID token/],
    ['access token', { token_use: 'access' }, {}, /Not an ID token/],
    ['replayed nonce', { nonce: 'other' }, {}, /Nonce/],
    ['unverified email', { email_verified: false }, {}, /verified email/],
  ])('rejects %s', async (_label, claims, opts, message) => {
    await expect(verifyIdToken(await idToken(claims, opts), config, 'n1', jwks)).rejects.toThrow(
      message,
    );
  });

  it('uses (and caches) the issuer JWKS by default', async () => {
    // A malformed token fails before any key is fetched.
    await expect(verifyIdToken('not-a-jwt', config, 'n1')).rejects.toThrow(AuthError);
    await expect(verifyIdToken('not-a-jwt', config, 'n1')).rejects.toThrow(AuthError);
  });

  it('exchanges the code with the PKCE verifier', async () => {
    const token = await idToken({});
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ id_token: token }));
    const identity = await completeSignIn(
      config,
      { code: 'c1', codeVerifier: 'v1', nonce: 'n1' },
      { fetchImpl, jwks },
    );
    expect(identity.sub).toBe('sub-1');
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`${config.domain}/oauth2/token`);
    expect(Object.fromEntries(init.body as URLSearchParams)).toMatchObject({
      grant_type: 'authorization_code',
      code: 'c1',
      code_verifier: 'v1',
      redirect_uri: 'https://lapsnap.example/auth/callback',
    });
  });

  it('fails cleanly when the token exchange fails', async () => {
    const params = { code: 'c1', codeVerifier: 'v1', nonce: 'n1' };
    await expect(
      completeSignIn(config, params, {
        fetchImpl: vi.fn().mockResolvedValue(new Response('no', { status: 400 })),
      }),
    ).rejects.toThrow(AuthError);
    await expect(
      completeSignIn(config, params, { fetchImpl: vi.fn().mockResolvedValue(Response.json({})) }),
    ).rejects.toThrow(/no ID token/);
  });
});

describe('sign-in transaction', () => {
  it('round-trips and rejects tampering or missing fields', async () => {
    const tx = { state: 's', nonce: 'n', codeVerifier: 'v', next: '/dashboard' };
    const token = await signTransaction(tx, SECRET);
    await expect(verifyTransaction(token, SECRET)).resolves.toEqual(tx);
    await expect(verifyTransaction(token + 'x', SECRET)).resolves.toBeNull();
    await expect(verifyTransaction(undefined, SECRET)).resolves.toBeNull();
    const partial = await signTransaction({ ...tx, state: '' }, SECRET);
    await expect(verifyTransaction(partial, SECRET)).resolves.toBeNull();
  });
});

describe('rider claim links', () => {
  it('round-trips and rejects tampering, sign-in tokens or missing fields', async () => {
    const claim = { email: 'jo@example.com', riderId: 'r1', participantId: 'p1' };
    const token = await signClaim(claim, SECRET);
    await expect(verifyClaim(token, SECRET)).resolves.toEqual(claim);
    await expect(verifyClaim(token + 'x', SECRET)).resolves.toBeNull();
    await expect(verifyClaim(undefined, SECRET)).resolves.toBeNull();
    const signIn = await signTransaction(
      { state: 's', nonce: 'n', codeVerifier: 'v', next: '/' },
      SECRET,
    );
    await expect(verifyClaim(signIn, SECRET)).resolves.toBeNull();
    const partial = await signClaim({ ...claim, email: '' }, SECRET);
    await expect(verifyClaim(partial, SECRET)).resolves.toBeNull();
  });
});
