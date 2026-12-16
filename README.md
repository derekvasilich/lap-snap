# LapSnap

Cycling race photos, tied to the results: every photo is a moment in a rider's race (lap, position, gap, group).

The full product and build plan is in [LapSnapBuild.md](LapSnapBuild.md).

## Repo layout

| Path | What |
|---|---|
| `packages/core` | Shared business logic: fees, tax, checkout maths, race context (positions, gaps, groups, race moments) |
| `packages/db` | Drizzle schema + migrations (single source of truth for the database), client, migration runner |
| `apps/web` | Next.js app: events, race results with photo counts, Rider Race Story, photo pages, search |
| `services/ingest` | TypeScript Lambdas: import results (Zone4, racetiming.ca, CrossMgr) into the database with race context; migrations |
| `services/tagging` | Python: photo tagging + timing solver _(coming)_ |
| `infra` | AWS CDK: Aurora Serverless v2 + Data API, S3, CloudFront, SQS, Lambdas (checked by cdk-nag) |

## Getting started

Requirements: Node 24 (`nvm use`), Docker Desktop.

```sh
npm install
npm test                 # unit tests (100% coverage required in packages/core)
npm run test:integration # database tests against Postgres + pgvector in Docker
```

Local database:

```sh
cp .env.example .env
npm run db:up            # Postgres 17 + pgvector on localhost:5432
export DATABASE_URL=postgres://lapsnap:lapsnap@localhost:5432/lapsnap
npm run db:migrate
npm run db:seed          # demo results (Zone4, racetiming.ca, CrossMgr) + placeholder photos
npm run dev              # web app on http://localhost:3000
```

Try the Rider Race Story: http://localhost:3000/events/2025-hardwood-cross-o-cup-p-b-trek/category-a-men-17/33

Photographer sign-in: locally, "Photographer sign in" uses an email-only development login (no password). In AWS it goes through Cognito managed login; set `SESSION_SECRET`, `APP_URL` and the `COGNITO_*` values from the stack outputs (see `.env.example`).

## Changing the database schema

1. Edit the Drizzle schema in `packages/db/src/schema/`.
2. Run `npm run db:generate` and commit the generated migration in `packages/db/drizzle/`.
3. Migrations must be backward-compatible with the deployed code (expand / contract).

CI fails if the schema changes without a committed migration.

## Checks (same as CI)

```sh
npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:integration
```

## Deploying (AWS CDK)

One AWS account, two stages. Region defaults to `ca-central-1`.

```sh
cd infra
npx cdk bootstrap                                          # once per account/region
npx cdk deploy -c stage=dev
npx cdk deploy -c stage=prod -c webOrigins=https://your.domain
```

Migrations run automatically during each deploy. To import results, send a message to the import queue (or invoke the `ImportResults` function directly):

```json
{ "url": "https://zone4.ca/race/2025-10-05/31a1c7c6/results" }
{ "url": "https://racetiming.ca/rr4eventpage.php?EventId=2640", "overrides": { "eventDate": "2025-09-14" } }
```

