import type { SQSEvent } from 'aws-lambda';
import { describe, expect, it, vi } from 'vitest';
import type { PersistSummary } from '../persist';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileRawPayloadStore, s3RawPayloadStore } from '../raw-store';
import { createImportHandler, depsFromEnv, handler as importHandler } from './import-results';
import { createMigrateHandler, migrationConfigFromEnv } from './migrate';
import { parseImportRequest } from './request';

const summary: PersistSummary = {
  eventId: 'e1',
  eventSlug: 'hardwood-2025',
  status: 'imported',
  races: 1,
  participants: 10,
  passings: 50,
  moments: 4,
  warnings: [],
};

const sqs = (...bodies: string[]): SQSEvent =>
  ({
    Records: bodies.map((body, i) => ({ messageId: `m${i}`, body })),
  }) as SQSEvent;

const quietLog = () => ({ info: vi.fn(), error: vi.fn() });

describe('parseImportRequest', () => {
  it('accepts a full request', () => {
    const request = {
      url: 'https://zone4.ca/race/2025-10-05/31a1c7c6/results',
      timeZone: 'America/Toronto',
      overrides: {
        eventDate: '2025-10-05',
        discipline: 'cx',
        raceStarts: { '12': 1_759_685_274_317 },
        final: true,
      },
      force: true,
    };
    expect(parseImportRequest(request)).toEqual(request);
  });

  it.each([
    [{}],
    [{ url: 'not a url' }],
    [{ url: 'ftp://example.com/results.html' }],
    [{ url: 'https://example.com/r.html', overrides: { eventDate: '5 Oct 2025' } }],
    [{ url: 'https://example.com/r.html', overrides: { raceStarts: { a: -1 } } }],
  ])('rejects %j', (input) => {
    expect(() => parseImportRequest(input)).toThrow();
  });
});

describe('import handler', () => {
  it('runs a direct invocation and returns the summaries', async () => {
    const run = vi.fn().mockResolvedValue([summary]);
    const handler = createImportHandler(run, quietLog());
    await expect(handler({ url: 'https://example.com/r.html' })).resolves.toEqual([summary]);
    expect(run).toHaveBeenCalledWith({ url: 'https://example.com/r.html' });
  });

  it('throws on an invalid direct invocation', async () => {
    const run = vi.fn();
    await expect(createImportHandler(run, quietLog())({ nope: true })).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it('reports only the failed SQS messages so the rest are not retried', async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce([summary])
      .mockRejectedValueOnce(new Error('HTTP 503'));
    const log = quietLog();
    const handler = createImportHandler(run, log);
    const result = await handler(
      sqs(
        JSON.stringify({ url: 'https://a.example/r.html' }),
        JSON.stringify({ url: 'https://b.example/r.html' }),
        'not json',
        JSON.stringify({ url: 'nope' }),
      ),
    );
    expect(result).toEqual({
      batchItemFailures: [
        { itemIdentifier: 'm1' },
        { itemIdentifier: 'm2' },
        { itemIdentifier: 'm3' },
      ],
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledTimes(3);
  });

  it('builds production dependencies from the environment', () => {
    expect(() => depsFromEnv({})).toThrow(/RAW_PAYLOAD_BUCKET/);
    const deps = depsFromEnv({
      RAW_PAYLOAD_BUCKET: 'raw',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/none',
    });
    expect(deps.storeRawPayload).toBeTypeOf('function');
    expect(deps.db).toBeDefined();
    expect(deps.fetchImpl).toBeTypeOf('function');
  });

  it('wires production dependencies lazily on first invocation', async () => {
    vi.stubEnv('RAW_PAYLOAD_BUCKET', '');
    await expect(importHandler({ url: 'https://example.com/r.html' })).rejects.toThrow(
      /RAW_PAYLOAD_BUCKET/,
    );
    vi.unstubAllEnvs();
  });
});

describe('migrate handler', () => {
  const env = {
    DB_CLUSTER_ARN: 'arn:aws:rds:ca-central-1:123456789012:cluster:lapsnap',
    DB_SECRET_ARN: 'arn:aws:secretsmanager:ca-central-1:123456789012:secret:db',
  };

  it('requires the cluster and secret ARNs', () => {
    expect(() => migrationConfigFromEnv({})).toThrow(/DB_CLUSTER_ARN/);
    expect(migrationConfigFromEnv({ ...env, DB_NAME: 'other' }).database).toBe('other');
  });

  it('runs migrations from the bundled folder, or MIGRATIONS_FOLDER', async () => {
    const migrate = vi.fn().mockResolvedValue(undefined);
    await expect(createMigrateHandler(migrate, env)()).resolves.toEqual({ migrated: true });
    expect(migrate).toHaveBeenCalledWith(
      { resourceArn: env.DB_CLUSTER_ARN, secretArn: env.DB_SECRET_ARN, database: 'lapsnap' },
      expect.stringMatching(/drizzle$/),
    );
    await createMigrateHandler(migrate, { ...env, MIGRATIONS_FOLDER: '/var/task/drizzle' })();
    expect(migrate).toHaveBeenLastCalledWith(expect.anything(), '/var/task/drizzle');
  });
});

describe('s3RawPayloadStore', () => {
  it('puts the payload with its content type and source', async () => {
    const send = vi.fn().mockResolvedValue({});
    await s3RawPayloadStore({ send } as never, 'raw-bucket')('raw/zone4/abc.html', {
      platform: 'zone4',
      sourceUrl: 'https://zone4.ca/race/2025-10-05/31a1c7c6/results?é',
      contentType: 'text/html',
      body: '<html></html>',
    });
    const input = send.mock.calls[0]![0].input;
    expect(input).toMatchObject({
      Bucket: 'raw-bucket',
      Key: 'raw/zone4/abc.html',
      Body: '<html></html>',
      ContentType: 'text/html; charset=utf-8',
      Metadata: {
        platform: 'zone4',
        'source-url': 'https://zone4.ca/race/2025-10-05/31a1c7c6/results?%C3%A9',
      },
    });
  });
});

describe('migrate handler while the database wakes', () => {
  it('retries DatabaseResumingException', async () => {
    const migrate = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('resuming'), { name: 'DatabaseResumingException' }),
      )
      .mockResolvedValueOnce(undefined);
    const handler = createMigrateHandler(
      migrate,
      { DB_CLUSTER_ARN: 'arn:cluster', DB_SECRET_ARN: 'arn:secret' },
      { delayMs: 0 },
    );
    await expect(handler()).resolves.toEqual({ migrated: true });
    expect(migrate).toHaveBeenCalledTimes(2);
  });
});

describe('fileRawPayloadStore', () => {
  it('writes the payload under the root directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'raw-'));
    await fileRawPayloadStore(root)('raw/zone4/abc.html', {
      platform: 'zone4',
      sourceUrl: 'https://zone4.ca/x',
      contentType: 'text/html',
      body: '<html>hi</html>',
    });
    expect(readFileSync(join(root, 'raw/zone4/abc.html'), 'utf8')).toBe('<html>hi</html>');
  });
});
