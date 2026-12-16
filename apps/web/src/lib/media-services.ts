import 'server-only';
import { SQSClient } from '@aws-sdk/client-sqs';
import {
  createS3Client,
  inlinePhotoQueue,
  s3PhotoStorage,
  sqsPhotoQueue,
  storageConfigFromEnv,
  type PhotoQueue,
} from '@lapsnap/media';
import { getDb } from './db';
import { s3UploadStore } from './upload-store';
import type { UploadStore } from './uploads';

interface MediaServices {
  uploads: UploadStore;
  /** Removes derivatives (public bucket) for deleted photos. */
  derivatives: UploadStore;
  queue: PhotoQueue;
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
  services = {
    uploads: s3UploadStore(s3, config.originalsBucket),
    derivatives: s3UploadStore(s3, config.derivativesBucket),
    queue: queueUrl
      ? sqsPhotoQueue(new SQSClient({}), queueUrl)
      : inlinePhotoQueue({ db: getDb(), storage: s3PhotoStorage(s3, config) }),
  };
  return services;
}
