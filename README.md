# LapSnap

Cycling race photos, tied to the results: every photo is a moment in a rider's race (lap, position, gap, group).

The full product and build plan is in [LapSnapBuild.md](LapSnapBuild.md).

## Repo layout

| Path | What |
|---|---|
| `packages/core` | Shared business logic: fees, tax, checkout maths, race context (positions, gaps, groups, race moments) |
| `packages/db` | Drizzle schema + migrations (single source of truth for the database), client, migration runner |
| `apps/web` | Next.js app: events, race results with photo counts, Rider Race Story, photo pages, search; photographer dashboard (galleries, direct-to-S3 uploads, plate tagging, publishing) |
| `services/ingest` | TypeScript Lambdas: import results (Zone4, racetiming.ca, Timer Al, CrossMgr, uploaded Webscorer/Excel/CSV files) into the database with race context; migrations |
| `services/media` | TypeScript Lambda: process uploaded photos (EXIF capture time + camera, watermarked previews and thumbnails with sharp) |
| `services/tagging` | Python (uv): plate reading (RapidOCR / PP-OCR ONNX on CPU), roster constraint, burst sharing, camera clock + spot-lag solver, race placement; Lambda container |
| `infra` | AWS CDK: Aurora Serverless v2 + Data API, S3, CloudFront, SQS, Lambdas (checked by cdk-nag) |

## Getting started

Requirements: Node 24 (`nvm use`), Docker Desktop.

```sh
npm install
npm test                 # unit tests (100% coverage required in packages/core)
npm run test:integration # database + S3 tests against Postgres/pgvector and RustFS in Docker
```

Local database:

```sh
cp .env.example .env
npm run db:up            # Postgres 17 + pgvector on :5432, S3-compatible storage (RustFS) on :9000
export DATABASE_URL=postgres://lapsnap:lapsnap@localhost:5432/lapsnap
npm run db:migrate
npm run db:seed          # demo results (Zone4, racetiming.ca, CrossMgr) + placeholder photos
npm run dev              # web app on http://localhost:3000
```

Try the Rider Race Story: http://localhost:3000/events/2025-hardwood-cross-o-cup-p-b-trek/category-a-men-17/33

Uploading photos: sign in, create a gallery, and drop JPEGs on it. The browser uploads straight to storage (presigned multipart PUTs, 8 MB parts, 3 files at a time); locally each photo is processed right away in the web server, in AWS the `ProcessPhoto` Lambda picks it up from the photo queue. Type a plate number under a photo to tag the rider: LapSnap places the photo on the lap they were riding, with their position and gap. Publish the gallery to put tagged photos in the results and Race Stories.

Automatic tagging: in AWS every processed photo goes to plate reading, then the gallery is solved: each camera's clock offset and the photographer's spot on the lap are worked out from the plate reads against the timing data, every photo's capture time is corrected and each tag is placed on the lap the rider was riding. Plate reads that the timing confirms are published automatically; the rest show as "possible" for the photographer to confirm (✓) or reject (×). Locally, run it by hand after uploading (needs [uv](https://docs.astral.sh/uv/)):

```sh
npm run tag -- <gallery-id>     # read plates in every photo, then solve the gallery
```

Photographer sign-in: locally, "Photographer sign in" uses an email-only development login (no password). In AWS it goes through Cognito managed login; set `SESSION_SECRET`, `APP_URL` and the `COGNITO_*` values from the stack outputs (see `.env.example`).

## Changing the database schema

1. Edit the Drizzle schema in `packages/db/src/schema/`.
2. Run `npm run db:generate` and commit the generated migration in `packages/db/drizzle/`.
3. Migrations must be backward-compatible with the deployed code (expand / contract).

CI fails if the schema changes without a committed migration.

## Checks (same as CI)

```sh
npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:integration
cd services/tagging && uv run ruff check . && uv run pyright && uv run pytest -m "" --cov
```

## Deploying (AWS CDK)

One AWS account, two stages. Region defaults to `ca-central-1`.

```sh
cd infra
npx cdk bootstrap                                          # once per account/region
npx cdk deploy -c stage=dev
npx cdk deploy -c stage=prod -c webOrigins=https://your.domain
```

Add `-c alertEmail=you@example.com` to be emailed when anything fails for good (a message in a dead-letter queue, or a failed payout or cleanup run); confirm the subscription email AWS sends after the deploy. Add `-c emailDomain=lapsnap.ca` once the domain is decided: it creates the SES identity (add the `EmailDkimRecord*` outputs to DNS), sends Cognito's emails from `no-reply@` that domain, and turns on email sign-in codes. Migrations run automatically during each deploy.

### Web app (Amplify Hosting)

Use the `WebComputeRoleArn` output as the SSR compute role, and set these environment variables:

| Variable | Value |
| --- | --- |
| `APP_URL` | The site's own URL, e.g. `https://lapsnap.ca` (no trailing slash) |
| `SESSION_SECRET` | A random string of at least 32 characters (`openssl rand -base64 48`) |
| `DB_CLUSTER_ARN` | Output `DatabaseClusterArn` |
| `DB_SECRET_ARN` | Output `DatabaseSecretArn` |
| `ORIGINALS_BUCKET` | Output `OriginalsBucket` |
| `DERIVATIVES_BUCKET` | Output `DerivativesBucket` |
| `RAW_PAYLOAD_BUCKET` | Output `RawPayloadsBucket` |
| `NEXT_PUBLIC_MEDIA_BASE_URL` | `https://` + output `DerivativesCdnDomain` |
| `PHOTO_QUEUE_URL` | Output `PhotoQueueUrl` |
| `TAGGING_QUEUE_URL` | Output `TaggingQueueUrl` |
| `SOLVE_QUEUE_URL` | Output `SolveQueueUrl` |
| `COGNITO_ISSUER` | Output `CognitoIssuer` |
| `COGNITO_CLIENT_ID` | Output `CognitoClientId` |
| `COGNITO_DOMAIN` | Output `CognitoDomain` |
| `EMAIL_FROM` | e.g. `LapSnap <orders@lapsnap.ca>`, an address on the SES-verified domain |
| `STRIPE_SECRET_KEY` | Stripe secret key (test mode until launch) |
| `STRIPE_WEBHOOK_SECRET` | Signing secret of the webhook for your account's events |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Signing secret of the webhook for connected accounts' events |

`DB_NAME` defaults to `lapsnap`. Don't set `AUTH_DEV_LOGIN`, `MAILPIT_URL` or `LOCAL_TAGGING` in AWS: they're for local development.

### After the first deploy

- **Stripe:** add two webhooks pointing at `{APP_URL}/api/stripe/webhook`, one for your account's events and one for connected accounts' events, and put their signing secrets in the variables above. Put the secret key in the `StripeSecretArn` secret too (payouts read it from there; until then the payout run does nothing).
- **Email:** a new SES account is in the sandbox and only sends to verified addresses. Verify testers' addresses, and request production access in the SES console before launch.
- **Text-message sign-in codes:** SNS starts in an SMS sandbox too. Verify testers' phone numbers, and request production access before launch. Texting US numbers also needs a registered sending number.
- **Sign-in:** photographers sign up on Cognito's managed login page, and MFA is required: an authenticator app, a text message, or (with `emailDomain`) an email code. Riders never need an account. If a user pool created before MFA was required won't switch over, recreate it (it held no real users).

### Importing results

To import results, send a message to the import queue (or invoke the `ImportResults` function directly):

```json
{ "url": "https://zone4.ca/race/2025-10-05/31a1c7c6/results" }
{ "url": "https://racetiming.ca/rr4eventpage.php?EventId=2640" }
```

racetiming.ca event pages carry no date; the importer looks it up in the event list on the racetiming.ca homepage. If the event isn't listed there, pass one: `"overrides": { "eventDate": "2026-10-25" }`.

