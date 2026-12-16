/**
 * Lambda: process uploaded photos from the photo queue. Partial batch failures are reported so
 * only failed photos retry (then land in the DLQ).
 */
import { createDbFromEnv } from '@lapsnap/db';
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { processPhoto, type ProcessDeps } from '../process-photo';
import { createS3Client, s3PhotoStorage, storageConfigFromEnv } from '../storage';

type Process = (photoId: string) => Promise<unknown>;

export function createProcessHandler(process: Process, log: Pick<Console, 'error'> = console) {
  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];
    for (const record of event.Records) {
      try {
        const { photoId } = JSON.parse(record.body) as { photoId?: unknown };
        if (typeof photoId !== 'string') throw new Error('Message has no photoId');
        await process(photoId);
      } catch (err) {
        log.error(
          JSON.stringify({
            msg: 'photo processing failed',
            messageId: record.messageId,
            error: String(err),
          }),
        );
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }
    return { batchItemFailures };
  };
}

export function depsFromEnv(env: Record<string, string | undefined> = process.env): ProcessDeps {
  const config = storageConfigFromEnv(env);
  return {
    db: createDbFromEnv(env),
    storage: s3PhotoStorage(createS3Client(config), config),
    timeZone: env.DEFAULT_TIME_ZONE,
  };
}

let deps: ProcessDeps | undefined;

export const handler = createProcessHandler((photoId) =>
  processPhoto((deps ??= depsFromEnv()), photoId),
);
