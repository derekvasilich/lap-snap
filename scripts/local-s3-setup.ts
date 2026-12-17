/**
 * Local S3 setup (RustFS in docker compose): create the photo buckets, allow browser uploads
 * (CORS) and make derivatives publicly readable, like the CloudFront CDN in AWS.
 * Safe to run repeatedly: `npm run db:up` runs it.
 */
import {
  CreateBucketCommand,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const endpoint = process.env.S3_ENDPOINT ?? 'http://localhost:9000';
const originals = process.env.ORIGINALS_BUCKET ?? 'lapsnap-originals';
const derivatives = process.env.DERIVATIVES_BUCKET ?? 'lapsnap-derivatives';
const s3 = new S3Client({
  endpoint,
  forcePathStyle: true,
  region: 'us-east-1',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'lapsnap',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'lapsnap-dev-secret',
  },
});

async function createBucket(name: string) {
  try {
    await s3.send(new CreateBucketCommand({ Bucket: name }));
  } catch (err) {
    const code = (err as { name?: string }).name;
    if (code !== 'BucketAlreadyOwnedByYou' && code !== 'BucketAlreadyExists') throw err;
  }
}

for (let attempt = 1; ; attempt++) {
  try {
    await createBucket(originals);
    break;
  } catch (err) {
    if (attempt >= 15) throw err;
    await new Promise((r) => setTimeout(r, 1000)); // storage still starting
  }
}
await createBucket(derivatives);

await s3.send(
  new PutBucketCorsCommand({
    Bucket: originals,
    CORSConfiguration: {
      CORSRules: [
        {
          // PUT: browser uploads. GET: buyers' browsers fetch bought originals (Save to Photos,
          // and Download all, which zips them in the browser).
          AllowedMethods: ['PUT', 'GET'],
          AllowedOrigins: ['http://localhost:3000', 'http://localhost:3100'],
          AllowedHeaders: ['*'],
          ExposeHeaders: ['ETag'],
          MaxAgeSeconds: 3600,
        },
      ],
    },
  }),
);
await s3.send(
  new PutBucketPolicyCommand({
    Bucket: derivatives,
    Policy: JSON.stringify({
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: { AWS: ['*'] },
          Action: ['s3:GetObject'],
          Resource: [`arn:aws:s3:::${derivatives}/*`],
        },
      ],
    }),
  }),
);
console.log(`Local S3 ready at ${endpoint}: ${originals}, ${derivatives}`);
