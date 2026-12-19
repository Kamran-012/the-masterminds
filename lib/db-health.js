/* Read-only view of migration state for health checks and drift reporting. */
const { readMigrations } = require("../db/migrate");

/**
 * Compare the committed migration files with schema_migrations.
 * Never throws: a missing table or a failing connection is reported, not fatal,
 * because health checks must answer even when the database is degraded.
 */
async function migrationState(query) {
  const files = readMigrations();
  let rows;
  try {
    rows = (await query("select version, checksum from schema_migrations order by version")).rows;
  } catch (error) {
    return {
      applied: 0,
      total: files.length,
      pending: files.map(migration => migration.version),
      drift: [],
      error: error.code || error.message
    };
  }

  const recorded = new Map(rows.map(row => [row.version, row.checksum]));
  const pending = files.filter(migration => !recorded.has(migration.version)).map(m => m.version);
  const drift = files
    .filter(migration => recorded.has(migration.version))
    .filter(migration => {
      const stored = recorded.get(migration.version);
      return Boolean(stored) && stored !== migration.checksum;
    })
    .map(migration => migration.version);

  return { applied: recorded.size, total: files.length, pending, drift };
}

module.exports = { migrationState };
