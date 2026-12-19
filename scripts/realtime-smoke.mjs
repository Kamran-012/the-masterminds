import fs from "node:fs";
import pg from "pg";

// Use the same local environment precedence as the GoRide server.
for (const file of [".env.local", ".env"]) {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}
import { createRealtime, rawSql } from "@neon/realtime/server";
import { createRealtimeClient } from "@neon/realtime/client";

const { Pool } = pg;
const required = ["DATABASE_URL", "NEON_REALTIME_URL", "NEON_REALTIME_SECRET"];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing ${key}. Run neon env pull --service postgres --service realtime.`);
    process.exit(1);
  }
}

const databaseUrl = new URL(process.env.DATABASE_URL);
const dbName = decodeURIComponent(databaseUrl.pathname.replace(/^\//, "")) || "neondb";
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const realtime = createRealtime({ secret: process.env.NEON_REALTIME_SECRET, db: dbName });
const client = createRealtimeClient({ url: process.env.NEON_REALTIME_URL });
let subscription;

function waitForSnapshot(predicate, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("Timed out waiting for the Realtime subscriber."));
    }, timeoutMs);
    let unsubscribe;
    unsubscribe = subscription.onChange(snapshot => {
      if (!predicate(snapshot)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(snapshot);
    });
  });
}

try {
  const query = rawSql(
    `select id, message, created_at
       from goride_realtime_demo_events
      where topic = $1
      order by id desc
      limit 25`,
    ["goride-demo"]
  );
  const sealed = await realtime.seal({ query });
  subscription = client.subscribe(sealed);

  await waitForSnapshot(snapshot => snapshot.status === "live");
  const message = "Realtime smoke test " + new Date().toISOString();
  const inserted = await pool.query(
    `insert into goride_realtime_demo_events (topic, message)
     values ('goride-demo', $1)
     returning id`,
    [message]
  );
  const id = String(inserted.rows[0].id);

  const received = await waitForSnapshot(snapshot =>
    (snapshot.data || []).some(row => String(row.id) === id)
  );
  const row = received.data.find(item => String(item.id) === id);
  console.log("SUBSCRIBER_RECEIVED");
  console.log(`id: ${row.id}`);
  console.log(`message: ${row.message}`);
  console.log("status: live");
} catch (error) {
  console.error("Realtime smoke test failed:", error.message);
  process.exitCode = 1;
} finally {
  subscription?.unsubscribe();
  client.close();
  await pool.end();
}

// The Realtime client may retain an internal background timer after close().
// All subscriptions and database resources are closed above, so terminate
// explicitly to keep this one-shot smoke test from hanging.
process.exit(process.exitCode ?? 0);
