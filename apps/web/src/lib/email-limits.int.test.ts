import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailSends, type AnyDatabase } from '@lapsnap/db';
import { startTestDatabase, type TestDatabase } from '@lapsnap/db/testing';
import { allowEmail, PER_RECIPIENT_PER_HOUR, PER_VISITOR_PER_HOUR } from './email-limits';

let testDb: TestDatabase;
let db: AnyDatabase;

beforeAll(async () => {
  testDb = await startTestDatabase();
  db = testDb.db as unknown as AnyDatabase;
});

afterAll(async () => {
  await testDb?.stop();
});

const at = (minutes: number) => new Date(Date.UTC(2027, 4, 15, 12, minutes));

describe('email limits', () => {
  it('caps emails to one address an hour, whatever kind, whoever asks', async () => {
    const sends = [];
    for (let i = 0; i <= PER_RECIPIENT_PER_HOUR; i++) {
      const kind = i % 2 ? 'claim' : 'order-links';
      sends.push(
        await allowEmail(db, { kind, recipient: ' Jo@Example.com', visitor: `v${i}` }, at(i)),
      );
    }
    expect(sends.filter(Boolean)).toHaveLength(PER_RECIPIENT_PER_HOUR);
    expect(sends.at(-1)).toBe(false);
    // An hour after the first ones, there's room again.
    expect(
      await allowEmail(db, { kind: 'claim', recipient: 'jo@example.com', visitor: 'v' }, at(61)),
    ).toBe(true);
  });

  it('caps the emails one visitor can ask for an hour', async () => {
    const sends = [];
    for (let i = 0; i <= PER_VISITOR_PER_HOUR; i++) {
      sends.push(
        await allowEmail(
          db,
          { kind: 'claim', recipient: `r${i}@example.com`, visitor: 'busy' },
          at(i),
        ),
      );
    }
    expect(sends.filter(Boolean)).toHaveLength(PER_VISITOR_PER_HOUR);
    expect(sends.at(-1)).toBe(false);
  });

  it('keeps the log for a day only', async () => {
    const before = (await db.select().from(emailSends)).length;
    expect(before).toBeGreaterThan(0);
    await allowEmail(
      db,
      { kind: 'claim', recipient: 'late@example.com', visitor: 'x' },
      at(60 * 26),
    );
    expect(await db.select().from(emailSends)).toHaveLength(1);
  });
});
