/**
 * Lambda: process uploaded photos from the photo queue. Partial batch failures are reported so
 * only failed photos retry (then land in the DLQ).
 */
import { SQSClient } from '@aws-sdk/client-sqs';
import { createDbFromEnv } from '@lapsnap/db';
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { processPhoto, type ProcessDeps, type ProcessResult } from '../process-photo';
import { createS3Client, s3PhotoStorage, storageConfigFromEnv } from '../storage';
import { sqsTaggingQueue, taggingQueueUrlsFromEnv, type TaggingQueue } from '../tagging-queue';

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

/** Process a photo, then hand it to plate reading. */
export function processThenTag(
  process: (photoId: string) => Promise<ProcessResult>,
  tagging: Pick<TaggingQueue, 'photoProcessed'>,
) {
  return async (photoId: string) => {
    const result = await process(photoId);
    if (result.status === 'processed') await tagging.photoProcessed(photoId);
    return result;
  };
}

let process_: ((photoId: string) => Promise<unknown>) | undefined;

function lazyProcess() {
  const deps = depsFromEnv();
  const tagging = sqsTaggingQueue(new SQSClient({}), taggingQueueUrlsFromEnv());
  return processThenTag((photoId) => processPhoto(deps, photoId), tagging);
}

export const handler = createProcessHandler((photoId) => (process_ ??= lazyProcess())(photoId));
