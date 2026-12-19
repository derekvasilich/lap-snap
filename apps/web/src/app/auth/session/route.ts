import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { CognitoTokenError, verifyCognitoIdToken } from '@/lib/auth/cognito-id-token';
import { startSession } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { upsertUser } from '@/lib/photographer';

const requestSchema = z.object({ idToken: z.string().min(1).max(16_384) });

export async function POST(request: NextRequest) {
  const issuer = process.env.COGNITO_ISSUER;
  const clientId = process.env.COGNITO_CLIENT_ID;
  const appUrl = process.env.APP_URL;
  if (!issuer || !clientId || !appUrl) {
    return NextResponse.json({ error: 'Sign-in is not configured' }, { status: 503 });
  }

  const origin = request.headers.get('origin');
  let requestOrigin: URL;
  try {
    if (!origin) return NextResponse.json({ error: 'Invalid request origin' }, { status: 403 });
    requestOrigin = new URL(origin);
  } catch (error) {
    if (error instanceof TypeError) {
      return NextResponse.json({ error: 'Invalid request origin' }, { status: 403 });
    }
    throw error;
  }
  if (requestOrigin.origin !== origin || requestOrigin.origin !== new URL(appUrl).origin) {
    return NextResponse.json({ error: 'Invalid request origin' }, { status: 403 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: 'Invalid sign-in response' }, { status: 400 });
    }
    throw error;
  }
  const body = requestSchema.safeParse(payload);
  if (!body.success)
    return NextResponse.json({ error: 'Invalid sign-in response' }, { status: 400 });

  try {
    const identity = await verifyCognitoIdToken(body.data.idToken, { issuer, clientId });
    await startSession(await upsertUser(getDb(), identity));
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof CognitoTokenError) {
      return NextResponse.json({ error: error.message }, { status: 401 });
    }
    throw error;
  }
}
