# LapSnap

Cycling race photos, tied to the results: every photo is a moment in a rider's race (lap, position, gap, group).

The full product and build plan is in [LapSnapBuild.md](LapSnapBuild.md).

## Repo layout

| Path | What |
|---|---|
| `packages/core` | Shared business logic: fees, tax, checkout maths, race context (positions, gaps, groups, race moments) |
| `packages/db` | Drizzle schema + migrations (single source of truth for the database), client, migration runner |
| `apps/web` | Next.js app _(coming next)_ |
| `services/ingest` | TypeScript Lambdas: results importers (Zone4, racetiming.ca, CrossMgr), race context, previews _(coming)_ |
| `services/tagging` | Python: photo tagging + timing solver _(coming)_ |
| `infra` | AWS CDK _(coming)_ |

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
DATABASE_URL=postgres://lapsnap:lapsnap@localhost:5432/lapsnap npm run db:migrate
```

## Changing the database schema

1. Edit the Drizzle schema in `packages/db/src/schema/`.
2. Run `npm run db:generate` and commit the generated migration in `packages/db/drizzle/`.
3. Migrations must be backward-compatible with the deployed code (expand / contract).

CI fails if the schema changes without a committed migration.

## Checks (same as CI)

```sh
npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:integration
```
