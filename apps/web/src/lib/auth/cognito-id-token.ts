import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface CognitoIdentity {
  sub: string;
  email: string;
  name: string | null;
}

export interface CognitoTokenConfig {
  issuer: string;
  clientId: string;
}

export class CognitoTokenError extends Error {
  override name = 'CognitoTokenError';
}

const jwksCache = new Map<string, JWTVerifyGetKey>();

function remoteJwks(issuer: string): JWTVerifyGetKey {
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    jwksCache.set(issuer, jwks);
  }
  return jwks;
}

export async function verifyCognitoIdToken(
  token: string,
  config: CognitoTokenConfig,
  jwks: JWTVerifyGetKey = remoteJwks(config.issuer),
): Promise<CognitoIdentity> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: config.issuer,
      audience: config.clientId,
      algorithms: ['RS256'],
    }));
  } catch (error) {
    if (error instanceof errors.JOSEError) throw new CognitoTokenError('Invalid ID token');
    throw error;
  }

  if (payload.token_use !== 'id') throw new CognitoTokenError('Not an ID token');
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new CognitoTokenError('ID token has no subject');
  }
  if (typeof payload.email !== 'string' || payload.email_verified !== true) {
    throw new CognitoTokenError('A verified email address is required');
  }

  return {
    sub: payload.sub,
    email: payload.email,
    name: typeof payload.name === 'string' ? payload.name : null,
  };
}
