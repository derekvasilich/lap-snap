/**
 * Aurora Serverless v2 can pause when idle. The first Data API call after a pause fails with
 * DatabaseResumingException while the database wakes (~15 s); retry those calls.
 */
export function isDatabaseResuming(err: unknown): boolean {
  for (let e = err, depth = 0; e && depth < 5; depth++) {
    if ((e as { name?: unknown }).name === 'DatabaseResumingException') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export interface ResumeRetryOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function retryWhileResuming<T>(
  fn: () => Promise<T>,
  { attempts = 8, delayMs = 5_000, sleep = defaultSleep }: ResumeRetryOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts || !isDatabaseResuming(err)) throw err;
      await sleep(delayMs);
    }
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
