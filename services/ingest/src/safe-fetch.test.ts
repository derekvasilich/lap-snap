import { describe, expect, it, vi } from 'vitest';
import { assertPublicUrl, createSafeFetch, isPrivateAddress } from './safe-fetch';

const publicDns = async () => ['104.18.20.1'];

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '192.0.0.1',
    '198.18.0.1',
    '224.0.0.1',
    '::1',
    '::',
    'fd00::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    'not-an-ip',
  ])('blocks %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8'])(
    'allows %s',
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );
});

describe('assertPublicUrl', () => {
  it('accepts public http(s) URLs', async () => {
    await expect(assertPublicUrl('https://zone4.ca/race/x', publicDns)).resolves.toBeUndefined();
    await expect(
      assertPublicUrl('http://example.com:80/r.html', publicDns),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['not a url', /valid URL/],
    ['ftp://example.com/r.html', /https/],
    ['file:///etc/passwd', /https/],
    ['https://example.com:8080/r.html', /standard web port/],
    ['https://user:pw@example.com/r.html', /credentials/],
    ['http://169.254.169.254/latest/meta-data.html', /not a public/],
    ['http://[::1]/r.html', /not a public/],
  ])('rejects %s', async (url, message) => {
    await expect(assertPublicUrl(url, publicDns)).rejects.toThrow(message);
  });

  it('rejects hostnames that resolve to private addresses or not at all', async () => {
    await expect(
      assertPublicUrl('https://sneaky.example/r.html', async () => ['8.8.8.8', '10.0.0.5']),
    ).rejects.toThrow(/not a public/);
    await expect(
      assertPublicUrl('https://nowhere.example/r.html', async () => {
        throw new Error('ENOTFOUND');
      }),
    ).rejects.toThrow(/Can't find/);
  });
});

describe('createSafeFetch', () => {
  const response = (status: number, headers: Record<string, string> = {}) =>
    new Response(status === 200 ? 'ok' : null, { status, headers });

  it('fetches with the importer user agent and checks every redirect hop', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(301, { location: 'https://www.example.com/r.html' }))
      .mockResolvedValueOnce(response(200));
    const safeFetch = createSafeFetch({ resolve: publicDns, fetchImpl });
    const res = await safeFetch('http://example.com/r.html');
    expect(await res.text()).toBe('ok');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1]![0]).toBe('https://www.example.com/r.html');
    expect(fetchImpl.mock.calls[0]![1].headers['user-agent']).toMatch(/LapSnap/);
    expect(fetchImpl.mock.calls[0]![1].redirect).toBe('manual');
  });

  it('refuses a redirect into a private network', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(response(302, { location: 'http://169.254.169.254/latest' }));
    const safeFetch = createSafeFetch({ resolve: publicDns, fetchImpl });
    await expect(safeFetch('https://example.com/r.html')).rejects.toThrow(/not a public/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('stops after too many redirects', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => response(302, { location: '/again' }));
    const safeFetch = createSafeFetch({ resolve: publicDns, fetchImpl, maxRedirects: 2 });
    await expect(safeFetch('https://example.com/r.html')).rejects.toThrow(/Too many redirects/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('returns a 3xx without a Location header as-is', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(304));
    const res = await createSafeFetch({ resolve: publicDns, fetchImpl })('https://example.com/');
    expect(res.status).toBe(304);
  });

  it('uses real DNS and fetch by default', async () => {
    await expect(createSafeFetch()('http://localhost/r.html')).rejects.toThrow(/not a public/);
  });
});
