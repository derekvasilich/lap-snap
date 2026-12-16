import 'server-only';
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { getCurrentUser, type CurrentUser } from './auth/session';

export function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Same-origin check for JSON APIs called by our own pages. The session cookie is SameSite=Lax
 * (not sent on cross-site POSTs), and this rejects anything a browser marks as cross-origin.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return request.headers.get('sec-fetch-site') !== 'cross-site';
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

type Handler<S extends z.ZodType> = (user: CurrentUser, input: z.infer<S>) => Promise<Response>;

/** POST handler for a signed-in user with a JSON body validated by `schema`. */
export function jsonPost<S extends z.ZodType>(schema: S, handle: Handler<S>) {
  return async (request: Request): Promise<Response> => {
    if (!isSameOrigin(request)) return jsonError('Cross-origin request refused', 403);
    const user = await getCurrentUser();
    if (!user) return jsonError('Please sign in again', 401);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonError('Invalid JSON', 400);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success)
      return jsonError(parsed.error.issues[0]?.message ?? 'Invalid request', 400);
    return handle(user, parsed.data);
  };
}
