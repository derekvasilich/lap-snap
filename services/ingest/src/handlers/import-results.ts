/**
 * Lambda: import results. Triggered by the import SQS queue (one request per message, partial
 * batch failures reported so only failed messages retry, then land in the DLQ), or invoked
 * directly with an ImportRequest for ad-hoc imports.
 */
import { S3Client } from '@aws-sdk/client-s3';
import { createDbFromEnv } from '@lapsnap/db';
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { importResults, type ImportDeps, type ImportRequest } from '../import';
import type { PersistSummary } from '../persist';
import { s3RawPayloadStore } from '../raw-store';
import { createSafeFetch } from '../safe-fetch';
import { retryWhileResuming } from '../resume';
import { parseImportRequest } from './request';

type Run = (request: ImportRequest) => Promise<PersistSummary[]>;

function isSqsEvent(event: unknown): event is SQSEvent {
  return Array.isArray((event as SQSEvent | null)?.Records);
}

export function createImportHandler(run: Run, log: Pick<Console, 'info' | 'error'> = console) {
  async function handler(event: SQSEvent): Promise<SQSBatchResponse>;
  async function handler(event: unknown): Promise<PersistSummary[]>;
  async function handler(event: unknown): Promise<SQSBatchResponse | PersistSummary[]> {
    if (!isSqsEvent(event)) return run(parseImportRequest(event));

    const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];
    for (const record of event.Records) {
      try {
        const request = parseImportRequest(JSON.parse(record.body));
        const summaries = await run(request);
        log.info(JSON.stringify({ msg: 'imported', url: request.url, summaries }));
      } catch (err) {
        log.error(
          JSON.stringify({ msg: 'import failed', messageId: record.messageId, error: String(err) }),
        );
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }
    return { batchItemFailures };
  }
  return handler;
}

let deps: ImportDeps | undefined;

/** Production wiring, created on first use and reused across warm invocations. */
export function depsFromEnv(env: Record<string, string | undefined> = process.env): ImportDeps {
  const bucket = env.RAW_PAYLOAD_BUCKET;
  if (!bucket) throw new Error('RAW_PAYLOAD_BUCKET is not set');
  return {
    db: createDbFromEnv(env),
    storeRawPayload: s3RawPayloadStore(new S3Client({}), bucket),
    fetchImpl: createSafeFetch(),
  };
}

export const handler = createImportHandler((request) =>
  retryWhileResuming(() => importResults((deps ??= depsFromEnv()), request)),
);
