const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const server = fs.readFileSync("server.js", "utf8");
const migration = fs.readFileSync("db/migrations/008_neon_realtime_demo.sql", "utf8");
const client = fs.readFileSync("public/realtime-entry.js", "utf8");
const smoke = fs.readFileSync("scripts/realtime-smoke.mjs", "utf8");

test("Realtime demo table has a primary key and no row-level security", () => {
  assert.match(migration, /id bigserial primary key/i);
  assert.doesNotMatch(migration, /enable\s+row level security/i);
});

test("server seals a deterministic parameterized read-only query", () => {
  assert.match(server, /rawSql\(/);
  assert.match(server, /realtime\.seal\(\{ query \}\)/);
  assert.match(server, /where topic = \$1/);
  assert.match(server, /Only an admin can create a Realtime test event/);
  assert.match(server, /pg_current_xact_id\(\)::text as txid/);
});

test("browser subscribes with the official SDK and renews the sealed query", () => {
  assert.match(client, /createRealtimeClient/);
  assert.match(client, /client\.subscribe\(sealed\)/);
  assert.match(client, /subscription\.renew\(next\)/);
  assert.match(client, /window\.GoRide\.api/);
});

test("smoke test inserts a real row and waits for subscriber delivery", () => {
  assert.match(smoke, /createRealtimeClient/);
  assert.match(smoke, /insert into goride_realtime_demo_events/i);
  assert.match(smoke, /SUBSCRIBER_RECEIVED/);
  assert.match(smoke, /waitForSnapshot/);
});
