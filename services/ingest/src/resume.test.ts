import { describe, expect, it, vi } from 'vitest';
import { isDatabaseResuming, retryWhileResuming } from './resume';

const resuming = () => Object.assign(new Error('waking up'), { name: 'DatabaseResumingException' });

describe('isDatabaseResuming', () => {
  it('recognises the error directly or wrapped by Drizzle', () => {
    expect(isDatabaseResuming(resuming())).toBe(true);
    expect(isDatabaseResuming(new Error('query failed', { cause: resuming() }))).toBe(true);
    expect(isDatabaseResuming(new Error('syntax error'))).toBe(false);
    expect(isDatabaseResuming(null)).toBe(false);
  });
});

describe('retryWhileResuming', () => {
  it('retries while the database wakes, then returns', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fn = vi.fn().mockRejectedValueOnce(resuming()).mockResolvedValueOnce('ok');
    await expect(retryWhileResuming(fn, { sleep, delayMs: 10 })).resolves.toBe('ok');
    expect(sleep).toHaveBeenCalledWith(10);
  });

  it('does not retry other errors', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('syntax error'));
    await expect(retryWhileResuming(fn)).rejects.toThrow('syntax error');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after the last attempt', async () => {
    const fn = vi.fn().mockRejectedValue(resuming());
    await expect(retryWhileResuming(fn, { attempts: 3, delayMs: 1 })).rejects.toThrow('waking up');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
