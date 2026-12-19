/* Applies db/migrations/*.sql once each, in filename order.
 * Each migration runs transactionally under a transaction-scoped advisory lock.
 * SHA-256 checksums detect edits to migrations that have already been applied.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");
const LOCK_KEY = "8123456789";

function readMigrations() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter(file => file.endsWith(".sql"))
    .sort()
    .map(file => {
      const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      // Normalize CRLF to LF so checksums are consistent across platforms
      // (Git stores LF; Windows checkout may convert to CRLF).
      const sql = raw.replace(/\r\n/g, "\n");
      return {
        version: path.basename(file, ".sql"),
        sql,
        checksum: crypto.createHash("sha256").update(sql).digest("hex")
      };
    });
}

async function ensureMigrationsTable(db) {
  await db.query(
    `create table if not exists schema_migrations (
       version    text primary key,
       applied_at timestamptz not null default now(),
       checksum   text
     )`
  );
  await db.query(
    "alter table schema_migrations add column if not exists checksum text"
  );
}

async function appliedVersions(runner) {
  const result = await runner.query(
    "select version, checksum from schema_migrations"
  );
  return new Map(result.rows.map(row => [row.version, row.checksum]));
}

async function migrate(db) {
  await ensureMigrationsTable(db);
  const migrations = readMigrations();
  if (!migrations.length) return { applied: [], total: 0 };

  const applied = [];
  await db.withClient(async client => {
    await client.query("begin");
    try {
      await client.query("select pg_advisory_xact_lock($1::bigint)", [LOCK_KEY]);
      const fresh = await appliedVersions(client);

      for (const migration of migrations) {
        if (fresh.has(migration.version)) {
          const oldChecksum = fresh.get(migration.version);
          if (oldChecksum && oldChecksum !== migration.checksum) {
            throw new Error(
              `Applied migration "${migration.version}" was modified. Add a new migration instead.`
            );
          }
          // Older migration records predate checksums; pin their current contents.
          if (!oldChecksum) {
            await client.query(
              "update schema_migrations set checksum = $2 where version = $1",
              [migration.version, migration.checksum]
            );
          }
          continue;
        }

        await client.query(migration.sql);
        await client.query(
          "insert into schema_migrations (version, checksum) values ($1, $2)",
          [migration.version, migration.checksum]
        );
        applied.push(migration.version);
      }

      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });

  return { applied, total: migrations.length };
}

module.exports = { migrate, readMigrations };

if (require.main === module) {
  const db = require("./index");
  db.init()
    .then(result => {
      const list = result && result.migrations ? result.migrations.applied : [];
      console.log(list.length ? `Applied: ${list.join(", ")}` : "No pending migrations.");
    })
    .catch(error => {
      console.error("Migration failed:", error.message);
      process.exitCode = 1;
    })
    .finally(() => db.close());
}
