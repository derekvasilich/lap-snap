/**
 * Hand-off to the Python tagging service (services/tagging):
 * - every processed photo goes to the tagging queue (plate reading, in parallel);
 * - a gallery solve (clocks, bursts, race placement) is requested on the FIFO solve queue,
 *   grouped by gallery so one gallery is never solved twice at once. The web app requests one
 *   whenever the photographer's tags change, since manual tags are evidence for the solver.
 * Locally (no queues) the web app runs both itself (apps/web local-tagging.ts).
 */
import { randomUUID } from 'node:crypto';
import { SendMessageBatchCommand, SendMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';

export interface TaggingQueue {
  photoProcessed(photoId: string): Promise<void>;
  requestSolve(galleryId: string): Promise<void>;
  /** Kit matching turned (back) on: fingerprint riders already found, without re-reading. */
  fingerprintPhotos(photoIds: string[]): Promise<void>;
}

export interface TaggingQueueUrls {
  taggingQueueUrl?: string;
  solveQueueUrl?: string;
}

export function taggingQueueUrlsFromEnv(
  env: Record<string, string | undefined> = process.env,
): TaggingQueueUrls {
  return {
    taggingQueueUrl: env.TAGGING_QUEUE_URL || undefined,
    solveQueueUrl: env.SOLVE_QUEUE_URL || undefined,
  };
}

export function sqsTaggingQueue(
  client: Pick<SQSClient, 'send'>,
  urls: TaggingQueueUrls,
): TaggingQueue {
  return {
    async photoProcessed(photoId) {
      if (!urls.taggingQueueUrl) return;
      await client.send(
        new SendMessageCommand({
          QueueUrl: urls.taggingQueueUrl,
          MessageBody: JSON.stringify({ photoId }),
        }),
      );
    },
    async fingerprintPhotos(photoIds) {
      if (!urls.taggingQueueUrl) return;
      for (let i = 0; i < photoIds.length; i += 10) {
        const res = await client.send(
          new SendMessageBatchCommand({
            QueueUrl: urls.taggingQueueUrl,
            Entries: photoIds.slice(i, i + 10).map((photoId, j) => ({
              Id: String(j),
              MessageBody: JSON.stringify({ photoId, fingerprint: true }),
            })),
          }),
        );
        if (res.Failed?.length) throw new Error(`Failed to queue ${res.Failed.length} photo(s)`);
      }
    },
    async requestSolve(galleryId) {
      if (!urls.solveQueueUrl) return;
      await client.send(
        new SendMessageCommand({
          QueueUrl: urls.solveQueueUrl,
          MessageBody: JSON.stringify({ galleryId }),
          MessageGroupId: galleryId,
          MessageDeduplicationId: randomUUID(),
        }),
      );
    },
  };
}
