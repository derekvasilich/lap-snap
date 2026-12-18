/**
 * Hand-off to the Python tagging service (services/tagging):
 * - every processed photo goes to the tagging queue (plate reading, in parallel);
 * - a gallery solve (clocks, bursts, race placement) is requested on the FIFO solve queue,
 *   grouped by gallery so one gallery is never solved twice at once. The web app requests one
 *   whenever the photographer's tags change, since manual tags are evidence for the solver.
 * Locally (no queues) the web app runs solves itself (apps/web local-tagging.ts); plate reading
 * runs by hand: `uv run lapsnap-tag <gallery-id>`.
 */
import { randomUUID } from 'node:crypto';
import { SendMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';

export interface TaggingQueue {
  photoProcessed(photoId: string): Promise<void>;
  requestSolve(galleryId: string): Promise<void>;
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
