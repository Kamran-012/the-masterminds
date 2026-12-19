/* Report pending or modified migrations without changing anything.
 * Exits non-zero when a migration file was edited after being applied, or when
 * the committed migration files include versions the database has not applied.
 */
const db = require("../db");
const { migrationState } = require("../lib/db-health");

async function main() {
  const state = await migrationState(db.query);
  console.log(`Migrations: ${state.applied}/${state.total} applied`);
  if (state.pending.length) console.log("Pending:", state.pending.join(", "));
  if (state.drift.length) console.log("Checksum drift:", state.drift.join(", "));
  if (state.error) console.log("Could not read schema_migrations:", state.error);

  if (state.error || state.pending.length || state.drift.length) {
    console.error("Migration drift detected.");
    process.exitCode = 1;
  } else {
    console.log("No pending migrations and no checksum drift.");
  }
}

main()
  .catch(error => {
    console.error("Drift check failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => db.close().catch(error => {
    console.error("Database close failed:", error.message);
    process.exitCode = 1;
  }));
