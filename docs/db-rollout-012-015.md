# Production rollout runbook — migrations 012–015

Scope: apply migrations `012_account_linking_safety`, `013_feature_branch_fields`,
`014_validate_feature_constraints` and `015_ride_lifecycle_arrival_and_start` to the
production database.

Status recorded in `DB-HANDOFF.md`: production has `001–011` recorded with checksums.
`012–015` are **not confirmed** for production. Nothing in this document has been run
against production.

Migrations `016–019` (ride transition guard, subscription periods, payment ledger,
admin audit log) are a **separate, later rollout**. Do not mix the two batches.

## 0. Preconditions

- A Neon branch/snapshot of production exists and is verified restorable (see
  `docs/db-restore-drill.md`).
- `DATABASE_URL_UNPOOLED` is set to the **direct** connection string. Migrations must not
  run through the pooler.
- The migration files match the committed versions. `npm test` is green.

## 1. Rehearse locally first (no production access)

```bash
REHEARSE_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/postgres" npm run db:rehearse
```

The script refuses any host that is not loopback. It builds two scratch databases, runs
`db/check` and `db/smoke` against both, compares their structure column by column and
drops them again. Recorded result on 6 Dec 2026 (Postgres 17):

```
[fresh]   schema, every migration, db:check and db:smoke succeeded
[upgrade] recorded 001-011, applied the rest, db:check and db:smoke succeeded
[shape]   fresh and upgraded databases match: 130 columns, 54 indexes,
          69 constraints, 12 triggers
Rehearsal passed.
```

## 2. Take the snapshot

In the Neon console (or CLI), create a snapshot/branch of the production branch and name it:

```
goride-production-before-db-upgrade-YYYY-MM-DD
```

Do not continue until the snapshot shows as ready.

## 3. Read-only pre-checks

Run these **before** applying anything. Each must return the stated result.

```sql
-- a. Confirms the starting point really is 001–011.
select version from schema_migrations order by version;

-- b. Migration 007/015 unique indexes stop on duplicates: expect zero rows.
select driver_phone, count(*) as active
  from rides
 where status in ('accepted', 'arrived', 'in_progress')
   and driver_phone is not null
 group by driver_phone having count(*) > 1;

-- c. Nothing should be waiting on a constraint validation: expect zero rows.
select conname from pg_constraint
 where connamespace = 'public'::regnamespace and convalidated = false;

-- d. Data the new constraints will validate: expect zero rows each.
select id, fare, commission from rides where fare < 0 or commission < 0;
select id from rides where rating is not null and (rating < 1 or rating > 5);
select id from rides
 where (pickup_lat is not null and (pickup_lat < -90 or pickup_lat > 90))
    or (pickup_lng is not null and (pickup_lng < -180 or pickup_lng > 180));
```

If (b), (c) or (d) returns rows, stop: resolve the data explicitly first. Do not "fix" it
with an ad-hoc update inside the rollout window.

## 4. Apply

```bash
# Direct connection, not the pooler.
DATABASE_URL_UNPOOLED="postgresql://…" npm run db:migrate
```

Expected output: `Applied: 012_account_linking_safety, 013_feature_branch_fields,
014_validate_feature_constraints, 015_ride_lifecycle_arrival_and_start`.

The runner applies everything inside one transaction under an advisory lock and refuses
to continue if an already-applied migration file was edited.

## 5. Verify

```sql
-- All four versions recorded, each with a checksum.
select version, applied_at, left(checksum, 12) as checksum_prefix
  from schema_migrations where version >= '012' order by version;

-- Expect zero rows: every constraint from 010/014/015 is validated.
select conname from pg_constraint
 where connamespace = 'public'::regnamespace and convalidated = false;

-- New lifecycle columns exist.
select column_name from information_schema.columns
 where table_name = 'rides' and column_name in ('arrived_at', 'started_at');

-- Account-linking tables from migration 012 exist.
select to_regclass('public.account_link_requests') as requests,
       to_regclass('public.account_link_audit') as audit;

-- Feature fields from migration 013 exist.
select column_name from information_schema.columns
 where table_name in ('rides', 'driver_applications')
   and column_name in ('subscription_plan', 'pickup_lat', 'pickup_lng', 'chat', 'rating')
 order by column_name;
```

Then run the repository checks against production:

```bash
DATABASE_URL="postgresql://…" npm run db:check   # expects "All 19 migrations … present"
DATABASE_URL="postgresql://…" npm run db:drift   # expects no pending migrations, no drift
```

`db:check` also asserts the objects added by `016–019`, so it will report them as missing
until that later rollout is applied. That is expected during this batch; use `db:drift` for
a purely checksum-based answer, and re-read section "Migrations" in its output.

Ride events: accept, arrival, start and completion are recorded by the trigger from
migration 011/015. After the first live ride, confirm with:

```sql
select ride_id, status, created_at, actor_user_id
  from ride_events order by created_at desc limit 10;
```

## 6. Rollback

Migrations 012–015 are additive (new tables, columns, indexes and constraints), so the
normal recovery is a **forward fix**: add a new numbered migration rather than editing
these.

If the schema must be reverted entirely:

1. Restore the snapshot `goride-production-before-db-upgrade-YYYY-MM-DD` into a new branch.
2. Point the deployment at the restored branch and verify `/api/health`.
3. Only then retire the failed branch.

There is no in-place down migration. Dropping the tables/columns by hand is a destructive,
manual decision that needs its own snapshot first.

## 7. Known limits of this runbook

- It does not deploy application code. The server already tolerates `012–015` being
  absent; deploying it before the migration is safe, the reverse is not tested.
- It does not link legacy admin/passenger identities. That is a separate controlled
  operation (OTP/link routes), audited by migration 012's tables.
- The exact production state was not verified from this environment (no production
  credentials were used). Section 3(a) is the verification.
