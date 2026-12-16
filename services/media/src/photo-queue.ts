/**
 * Hand a newly uploaded photo to processing: an SQS message in AWS (the process-photo Lambda
 * picks it up), or processed right away in local development.
 */
import { SendMessageBatchCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { processPhoto, type ProcessDeps } from './process-photo';

export interface PhotoQueue {
  enqueue(photoIds: string[]): Promise<void>;
}

export function sqsPhotoQueue(client: Pick<SQSClient, 'send'>, queueUrl: string): PhotoQueue {
  return {
    async enqueue(photoIds) {
      for (let i = 0; i < photoIds.length; i += 10) {
        const batch = photoIds.slice(i, i + 10);
        const res = await client.send(
          new SendMessageBatchCommand({
            QueueUrl: queueUrl,
            Entries: batch.map((photoId, j) => ({
              Id: String(j),
              MessageBody: JSON.stringify({ photoId }),
            })),
          }),
        );
        if (res.Failed?.length) {
          throw new Error(`Failed to queue ${res.Failed.length} photo(s) for processing`);
        }
      }
    },
  };
}

/** Local development: process immediately, one at a time. */
export function inlinePhotoQueue(deps: ProcessDeps): PhotoQueue {
  return {
    async enqueue(photoIds) {
      for (const photoId of photoIds) await processPhoto(deps, photoId);
    },
  };
}
