import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CognitoTokenError,
  verifyCognitoIdToken,
  type CognitoTokenConfig,
} from './cognito-id-token';

const config: CognitoTokenConfig = {
  issuer: 'https://cognito-idp.ca-central-1.amazonaws.com/ca-central-1_TEST',
  clientId: 'client123',
};

let sign: (claims?: Record<string, unknown>) => Promise<string>;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256' };
  jwks = createLocalJWKSet({ keys: [publicJwk] });
  sign = (claims = {}) =>
    new SignJWT({
      token_use: 'id',
      email: 'photographer@example.com',
      email_verified: true,
      name: 'Rider',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(config.issuer)
      .setAudience(config.clientId)
      .setSubject('cognito-user')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
});

describe('verifyCognitoIdToken', () => {
  it('returns identity only from a valid, verified Cognito ID token', async () => {
    await expect(verifyCognitoIdToken(await sign(), config, jwks)).resolves.toEqual({
      sub: 'cognito-user',
      email: 'photographer@example.com',
      name: 'Rider',
    });
  });

  it('rejects access tokens and unverified email addresses', async () => {
    await expect(
      verifyCognitoIdToken(await sign({ token_use: 'access' }), config, jwks),
    ).rejects.toBeInstanceOf(CognitoTokenError);
    await expect(
      verifyCognitoIdToken(await sign({ email_verified: false }), config, jwks),
    ).rejects.toBeInstanceOf(CognitoTokenError);
  });

  it('rejects tokens issued for another client or issuer', async () => {
    await expect(
      verifyCognitoIdToken(await sign(), { ...config, clientId: 'other-client' }, jwks),
    ).rejects.toBeInstanceOf(CognitoTokenError);
    await expect(
      verifyCognitoIdToken(await sign(), { ...config, issuer: 'https://other.example' }, jwks),
    ).rejects.toBeInstanceOf(CognitoTokenError);
  });
});
