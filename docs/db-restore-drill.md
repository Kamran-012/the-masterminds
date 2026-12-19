# Database backup and restore drill

Purpose: prove that a backup of the GoRide database can be restored and that the restored
copy is complete — same rows, same migration state, no unvalidated constraints — before we
need it in an emergency.

## What was rehearsed locally (6 Dec 2026)

On a disposable Postgres 17 container, using the database produced by the migration
rehearsal plus two rows of test data:

```bash
docker exec goride-rehearse pg_dump -U postgres -d goride_health_probe -Fc -f /tmp/drill.dump
docker exec goride-rehearse createdb -U postgres goride_restore_probe
docker exec goride-rehearse pg_restore -U postgres -d goride_restore_probe /tmp/drill.dump
```

Results:

```
source rows:   {"users":1,"rides":1,"migrations":19}
restored rows: {"users":1,"rides":1,"migrations":19}
restored unvalidated constraints: 0
```

So a custom-format dump restores the schema, the data and the migration bookkeeping
together. The dump was taken from a database whose schema was built by
`001–019`, i.e. the same shape the application expects.

## Production drill (Neon)

Run this on a quiet day, with the app still serving. It never touches the live branch.

1. **Snapshot.** Neon → Branches → create a snapshot/branch of production.
   Name: `goride-restore-drill-YYYY-MM-DD`.
2. **Wait for ready.** Do not restore from a branch that is still copying.
3. **Restore into a scratch branch.** Create a new database from that snapshot
   (`goride-restore-drill-restored-YYYY-MM-DD`).
4. **Compare row counts.** Run on both the live branch and the restored branch:

   ```sql
   select 'users' as t, count(*) from users
   union all select 'driver_applications', count(*) from driver_applications
   union all select 'rides', count(*) from rides
   union all select 'ride_events', count(*) from ride_events
   union all select 'application_events', count(*) from application_events
   union all select 'schema_migrations', count(*) from schema_migrations
   order by 1;
   ```

   Counts may differ on `rides`/`ride_events` if live traffic arrived between the snapshot
   and the comparison. Everything else must match exactly.

5. **Compare migration state.**

   ```sql
   select version, left(checksum, 12) as checksum_prefix
     from schema_migrations order by version;
   select count(*) as unvalidated from pg_constraint
    where connamespace = 'public'::regnamespace and convalidated = false;
   ```

   The restored copy must list the same versions with the same checksum prefixes, and
   `unvalidated` must be `0`.

6. **Exercise the restored copy.**

   ```bash
   DATABASE_URL="postgresql://…restored-branch…" npm run db:check
   DATABASE_URL="postgresql://…restored-branch…" npm run db:drift
   ```

   Both must pass without applying anything.

7. **Record the result** in `DB-HANDOFF.md` (date, snapshot name, counts, outcome) and
   discard the restored branch unless it is needed for the incident.

## Success criteria

- Row counts match (apart from live traffic written after the snapshot).
- Every migration version and checksum matches.
- No unvalidated constraints.
- `db:check` and `db:drift` pass on the restored copy.

## If the drill fails

Do not delete the snapshot. Capture the error, the Postgres version of both sides and the
`pg_restore` output, and treat production backups as unverified until it is understood.

## Not covered

- Point-in-time recovery semantics of the hosting plan (retention window, restore granularity)
  are a Neon plan property, not something this repository can verify.
- Restoring object storage (R2/S3) or secrets. Those are separate systems.
