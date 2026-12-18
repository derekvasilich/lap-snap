import 'server-only';
import { SQSClient } from '@aws-sdk/client-sqs';
import {
  createS3Client,
  inlinePhotoQueue,
  s3PhotoStorage,
  sqsPhotoQueue,
  sqsTaggingQueue,
  storageConfigFromEnv,
  taggingQueueUrlsFromEnv,
  type PhotoQueue,
  type TaggingQueue,
} from '@lapsnap/media';
import { getDb } from './db';
import { localTaggingQueue } from './local-tagging';
import { s3UploadStore } from './upload-store';
import type { UploadStore } from './uploads';

interface MediaServices {
  uploads: UploadStore;
  /** Removes derivatives (public bucket) for deleted photos. */
  derivatives: UploadStore;
  queue: PhotoQueue;
  /** Plate reading and gallery solves (Python tagging service). Locally, solves run in the
   * background (local-tagging.ts) and plate reading runs by hand. */
  tagging: TaggingQueue;
}

let services: MediaServices | undefined;

/**
 * S3 + processing queue for the web server. In AWS, PHOTO_QUEUE_URL hands photos to the
 * process-photo Lambda; locally (no queue) they are processed right away in this process.
 */
export function getMediaServices(): MediaServices {
  if (services) return services;
  const config = storageConfigFromEnv();
  const s3 = createS3Client(config);
  const queueUrl = process.env.PHOTO_QUEUE_URL;
  const sqs = new SQSClient({});
  services = {
    uploads: s3UploadStore(s3, config.originalsBucket),
    derivatives: s3UploadStore(s3, config.derivativesBucket),
    queue: queueUrl
      ? sqsPhotoQueue(sqs, queueUrl)
      : inlinePhotoQueue({ db: getDb(), storage: s3PhotoStorage(s3, config) }),
    tagging:
      process.env.SOLVE_QUEUE_URL || process.env.NODE_ENV === 'production'
        ? sqsTaggingQueue(sqs, taggingQueueUrlsFromEnv())
        : localTaggingQueue(),
  };
  return services;
}
