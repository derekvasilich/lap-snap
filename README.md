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

Photographer sign-in: locally, "Photographer sign in" uses an email-only development login (no password). In AWS, LapSnap provides a branded in-app Cognito sign-in and sign-up flow; set `SESSION_SECRET`, `APP_URL` and the `COGNITO_*` values from the stack outputs (see `.env.example`).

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
npx cdk deploy -c stage=dev                                # add -c webOrigins=… once the site is hosted
npx cdk deploy -c stage=prod -c webOrigins=https://your.domain
```

This deploys the backend. The website is deployed separately: see [Web app (Amplify Hosting)](#web-app-amplify-hosting).

On each push to `develop` (including a merged PR), CI runs the checks and then deploys `LapSnap-dev` if they all pass. The workflow uses GitHub OIDC; configure an AWS IAM OIDC provider for `token.actions.githubusercontent.com` and a role whose trust policy is restricted to this repository's `develop` branch (`repo:derekvasilich/lap-snap:ref:refs/heads/develop`). The role must be able to assume the CDK bootstrap deploy, file-publishing, image-publishing, and lookup roles in `ca-central-1`. Bootstrap the account/region with `npx cdk bootstrap aws://<account-id>/ca-central-1` first.

Set these GitHub **repository variables** (Settings → Secrets and variables → Actions → Variables):

- `AWS_DEPLOY_ROLE_ARN`: ARN of the OIDC role above.
- `AMPLIFY_DEV_WEB_ORIGIN`: exact public origin for the Amplify `develop` branch, e.g. `https://develop.<app-id>.amplifyapp.com` (no trailing slash). Include comma-separated origins if the dev site also uses a custom domain.

Add `-c alertEmail=you@example.com` to be emailed when anything fails for good (a message in a dead-letter queue, or a failed payout or cleanup run); confirm the subscription email AWS sends after the deploy. Add `-c emailDomain=lapsnap.ca` once the domain is decided: it creates the SES identity (add the `EmailDkimRecord*` outputs to DNS), sends Cognito's emails from `no-reply@` that domain, and turns on email sign-in codes. Migrations run automatically during each deploy.

### Web app (Amplify Hosting)

`cdk deploy` creates the backend only. It doesn't deploy the website. The Next.js app needs a server (pages rendered per request, API routes, server actions, sessions), so it can't be served as static files from S3. It runs on **Amplify Hosting** as an SSR app, which you set up once per stage. After that, every push to the connected branch redeploys the site.

The `DerivativesCdnDomain` CloudFront domain only serves photo previews. Opening it in a browser shows "Access Denied". That's expected.

Use **Amplify Hosting**, the product the AWS CLI calls `aws amplify`, not the newer `amplifygen3` product. `WebComputeRole` trusts `amplify.amazonaws.com`, so it only works with Hosting.

1. **Get the stack outputs** (stack `LapSnap-dev` or `LapSnap-prod`):

   ```sh
   aws cloudformation describe-stacks --stack-name LapSnap-dev \
     --query "Stacks[0].Outputs[].[OutputKey,OutputValue]" --output table
   ```

2. **Create the app.** In the Amplify console (same region as the stack, `ca-central-1`), choose **Create new app**, then **GitHub**, then authorize access to the repository. Pick the repo and the `develop` branch. Amplify watches this branch; a push to `develop` (including a merged PR) starts a new deployment.
   - Tick **My app is a monorepo** and enter `apps/web`. This sets `AMPLIFY_MONOREPO_APP_ROOT=apps/web` for you.
   - Build settings: Amplify picks up [`amplify.yml`](amplify.yml) from the repo root. Don't edit the build spec in the console.
   - In the `develop` branch settings, make sure **Auto build** is enabled. If it is disabled, merges won't trigger deployments.
   - **Service role:** let Amplify create one. It's only used for the build.
   - Under **Advanced settings**, add the environment variables from the table below. You won't know `APP_URL` until the app exists, so leave it out for now. Each variable's value is copied into the build, so a change only takes effect after a redeploy.
   - Save and deploy. The first build may fail or give a site that can't sign in. Steps 3 to 5 fix that.

3. **Set the compute role.** Go to **App settings**, then **IAM roles**, then **Compute role**, and choose the `WebComputeRoleArn` output. Without this, the server has no AWS credentials, so every page that touches the database, S3 or SQS fails.

4. **Set `APP_URL`.** The app's address is shown on its overview page: `https://develop.<app-id>.amplifyapp.com`, or a custom domain once you add one under **Hosting**, then **Custom domains**. Add it as `APP_URL`, with no trailing slash.

5. **Allow the site's address in CDK and redeploy the stack.** Browser uploads to S3 (CORS) and the Cognito sign-in callback only accept listed origins:

   ```sh
   cd infra
   npx cdk deploy -c stage=dev -c webOrigins=https://develop.<app-id>.amplifyapp.com
   ```

   Dev always allows `http://localhost:3000` as well. Separate several origins with commas, for example when adding a custom domain. Pass the same `-c webOrigins` on every later deploy of that stage. Otherwise the origin is removed again.

6. **Deploy and verify.** After setting the compute role and `APP_URL`, trigger one initial redeploy from the branch page so the build picks them up. Open the site and sign in to check it works. From then on, each push to `develop` automatically builds and deploys; merging a PR into `develop` is enough. Check the branch's **Auto build** setting if a merge doesn't start a build.

To do steps 2 to 4 from the command line instead, run `aws amplify create-app --platform WEB_COMPUTE --repository https://github.com/<owner>/lap-snap --access-token <GitHub token> --compute-role-arn <WebComputeRoleArn> --environment-variables AMPLIFY_MONOREPO_APP_ROOT=apps/web,...`. Then run `aws amplify create-branch --app-id <id> --branch-name develop --framework "Next.js - SSR"` and `aws amplify start-job --app-id <id> --branch-name develop --job-type RELEASE`.

**Environment variables.** Set them on the Amplify app. The build copies the server-side ones into `.env.production` inside the SSR artifact (see `amplify.yml`), because Amplify doesn't pass its variables to the server at runtime. The build also fails if either required database ARN is missing. If you add a server-side variable, add its name to the `grep` in `amplify.yml` too.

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
- **Sign-in:** photographers sign up in LapSnap's branded sign-in page. MFA is required: an authenticator app, a text message, or (with `emailDomain`) an email code. Deploy the CDK stack update before the web app so the Cognito client enables SRP for in-app sign-in; the managed-login OAuth callback remains available. Riders never need an account. If a user pool created before MFA was required won't switch over, recreate it (it held no real users).

### Importing results

To import results, send a message to the import queue (or invoke the `ImportResults` function directly):

```json
{ "url": "https://zone4.ca/race/2025-10-05/31a1c7c6/results" }
{ "url": "https://racetiming.ca/rr4eventpage.php?EventId=2640" }
```

racetiming.ca event pages carry no date; the importer looks it up in the event list on the racetiming.ca homepage. If the event isn't listed there, pass one: `"overrides": { "eventDate": "2026-10-25" }`.
