#!/usr/bin/env node
/*
 * DEV VERIFICATION ONLY — not production code, never deployed.
 *
 * Creates (or recreates) a scratch Postgres database for the browser pass in
 * docs/assistive-features-browser-check.md, then prints its connection URL.
 *
 * Required env:
 *   DEV_POSTGRES_ADMIN_URL  postgres:// URL for an admin connection (loopback only),
 *                           e.g. postgres://postgres:rehearse@127.0.0.1:55432/postgres
 *   DEV_SCRATCH_DB          database name to create
 * Optional env:
 *   DEV_SCRATCH_RECREATE=1  drop the database first if it already exists
 */
const { Client } = require("pg");

if (process.env.NODE_ENV === "production") {
  console.error("[dev-db] refusing to run in production");
  process.exit(1);
}

const ADMIN_URL = process.env.DEV_POSTGRES_ADMIN_URL;
const NAME = String(process.env.DEV_SCRATCH_DB || "").trim();
if (!ADMIN_URL || !NAME) {
  console.error("[dev-db] DEV_POSTGRES_ADMIN_URL and DEV_SCRATCH_DB are required");
  process.exit(1);
}
if (!/^[a-z][a-z0-9_]{2,60}$/.test(NAME)) {
  console.error("[dev-db] DEV_SCRATCH_DB must be lower-case letters, digits and underscores");
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(ADMIN_URL);
} catch {
  console.error("[dev-db] DEV_POSTGRES_ADMIN_URL is not a valid URL");
  process.exit(1);
}
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) {
  console.error(`[dev-db] refusing non-loopback host "${parsed.hostname}"; this creates scratch databases only`);
  process.exit(1);
}

async function main() {
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const existing = await admin.query("select 1 from pg_database where datname = $1", [NAME]);
  if (existing.rowCount && process.env.DEV_SCRATCH_RECREATE !== "1") {
    console.error(`[dev-db] database "${NAME}" already exists; set DEV_SCRATCH_RECREATE=1 to drop and recreate it`);
    await admin.end();
    process.exit(1);
  }
  if (existing.rowCount) {
    await admin.query(`drop database "${NAME}" with (force)`);
    console.log(`[dev-db] dropped existing "${NAME}"`);
  }
  await admin.query(`create database "${NAME}"`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = "/" + NAME;
  console.log(`[dev-db] created "${NAME}"`);
  console.log(`[dev-db] DATABASE_URL=${url.toString().replace(/\/\/[^@]*@/, "//<user>:<password>@")}`);
  console.log(`DEV_SEED_DATABASE_URL=${url.toString()}`);
  console.log(`DATABASE_URL=${url.toString()}`);
}

main().catch(error => {
  console.error("[dev-db] failed:", error.message);
  process.exit(1);
});
