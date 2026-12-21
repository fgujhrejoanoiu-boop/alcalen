# Alcalen shared runtime

## Deployment

Use a separate PostgreSQL 17 database in CI. For production, take a restorable snapshot before rollout and run the locked Prisma client against the selected environment. Supply matching `DATABASE_URL` and `DATABASE_DIRECT_URL` for the same logical database. Run the following from the repository root.

```sh
yarn install --immutable
yarn prisma generate
yarn workspace @calcom/prisma db-deploy
yarn prisma migrate status
yarn prisma migrate diff --from-schema-datasource schema.prisma --to-schema-datamodel schema.prisma --exit-code
```

The 16 batch migrations create 80 state tables and the usage ledger. The receipts migration requires PostgreSQL 14 or newer for CREATE OR REPLACE TRIGGER. It serializes repeated creates and prevents changing or truncating usage. The batch 16 checksum migration backfills F76–F80 and keeps the existing database index names. Pause writes while the five tables are locked, confirm the backfill on a snapshot and deploy the regenerated Prisma client alongside the application. Correct ledger mistakes with a compensating entry. Confirm a controlled restore in staging before promotion. Stop new writes before rolling the application back. Preserve ledger and receipt data on rollback. Reverting to a writer that ignores the receipt table would lose request conflict protection.

Use a secret manager for a dedicated random `ALCALEN_SIGNING_SECRET` (at least 32 characters), independent of `CALENDSO_ENCRYPTION_KEY`. Rotate with the issuer and expire old bearer sessions. Supply `NEXTAUTH_SECRET` and the public, trusted `NEXTAUTH_URL` for encrypted Cal.com sessions. A custom `API_KEY_PREFIX` must match the key issuer. Never expose secrets in public environment variables. The defaults for `ALCALEN_DEFAULT_RATE_LIMIT_RPM`, `ALCALEN_CIRCUIT_FAILURE_THRESHOLD` and `ALCALEN_CIRCUIT_WINDOW_MS` are 120, 5 and 30000. Buckets and circuit state are per feature, tenant and process. Enforce a fleet-wide limit at ingress, including request body size and time limits.

## Route contract

Each isolated feature mounts its own collection using `getSingleFeatureRouteHandlers`. The foundation alone exposes no business routes. The alias and canonical route must use the same feature key. Use either a signed service bearer, an API key in `X-Api-Key` or a Cal.com session. Cookie writes require matching Origin. Multi-team sessions must send an explicit `X-Tenant-Id` such as `team-42`. Membership must still be accepted. Personal keys get the member role. Mutations require operator or admin, with service allowed for create and edit.

- GET accepts id or status. The collection returns up to 100 active rows, newest update first. `stream=sse` sends a progress frame followed by the current snapshot, then closes.
- POST takes the real feature fields, up to 1 MiB of UTF-8 JSON. Keep the same Idempotency-Key across network retries. A repeat returns 200 without a second usage charge. Reusing the key for another validated input or a deleted row returns 409. Use a new key for a distinct action.
- PATCH uses the collection URL and includes id and expectedVersion in the body. DELETE uses query parameters id and expectedVersion. Always send the version displayed by the UI. Refresh on conflict and ask the user to reconcile changes.
- For a 429, honor Retry-After. For a 503, retain the correlation ID and retry safely. Verify the stored record before retrying an interrupted update. Dispatch signed events to external systems through a durable outbox when those features are integrated.

## Verification

Use a disposable database only. The PostgreSQL tests intentionally leave append-only ledger rows. In a test shell with the two database URLs already pointing at the disposable database, export `ALCALEN_TEST_DATABASE_URL="$DATABASE_URL"`. Run `yarn vitest run --config scripts/ci/alcalen.vitest.mjs` after migration. CI checks strict TypeScript, Biome, migrations, authenticated CRUD over HTTP, conflicting retries and transaction rollback. The separately configured monorepo tests and production build remain release gates. Branch protection in ci/main-rules.json is a proposed ruleset until the repository administrator installs it.
