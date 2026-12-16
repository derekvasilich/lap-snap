/**
 * Fetch for user-supplied results URLs (SSRF protection).
 *
 * Photographers paste results links that the server then fetches. CrossMgr pages can live on
 * any host, so before every request (and every redirect hop) we require http(s), the default
 * port, and a hostname that resolves only to public addresses. This stops a pasted URL from
 * reaching cloud metadata endpoints, localhost, or private networks.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ImporterError, IMPORTER_USER_AGENT, type FetchLike } from '@lapsnap/core';

export type Resolver = (hostname: string) => Promise<string[]>;

const defaultResolver: Resolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

/** True for loopback, private, link-local, CGNAT, multicast, reserved and unique-local ranges. */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      /^fe[89ab]/.test(lower) ||
      lower.startsWith('ff')
    );
  }
  return true;
}

export async function assertPublicUrl(url: string, resolve: Resolver = defaultResolver) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ImporterError(`Not a valid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ImporterError('Results links must start with https:// or http://');
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    throw new ImporterError('Results links must use the standard web port');
  }
  if (parsed.username || parsed.password) {
    throw new ImporterError('Results links must not contain credentials');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addresses.length === 0) throw new ImporterError(`Can't find the website ${host}`);
  if (addresses.some(isPrivateAddress)) {
    throw new ImporterError(`${host} is not a public website`);
  }
}

export interface SafeFetchOptions {
  resolve?: Resolver;
  fetchImpl?: typeof fetch;
  maxRedirects?: number;
  timeoutMs?: number;
}

export function createSafeFetch({
  resolve = defaultResolver,
  fetchImpl = fetch,
  maxRedirects = 3,
  timeoutMs = 20_000,
}: SafeFetchOptions = {}): FetchLike {
  return async (url, init) => {
    let current = url;
    for (let hop = 0; ; hop++) {
      await assertPublicUrl(current, resolve);
      const res = await fetchImpl(current, {
        headers: { 'user-agent': IMPORTER_USER_AGENT, ...init?.headers },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        if (hop >= maxRedirects) throw new ImporterError(`Too many redirects from ${url}`);
        current = new URL(location, current).toString();
        continue;
      }
      return res;
    }
  };
}
