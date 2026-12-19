#!/usr/bin/env node
"use strict";
/* Loads the place knowledge base (geo/biratnagar-places.json + lib/biratnagar-landmarks.js)
 * into Postgres place_records, with trigram search text and pgvector embeddings.
 *
 *   DATABASE_URL=... npm run db:migrate     # creates the tables (migration 033)
 *   DATABASE_URL=... npm run places:sync
 *
 * Use a Neon test branch or a local database first. Re-run after rebuilding the map data.
 * Map data © OpenStreetMap contributors, ODbL 1.0. */

const db = require("../db");
const { syncRecords } = require("../lib/place-rag");

syncRecords(db)
  .then(result => {
    console.log(`place_records: ${result.upserted} upserted, ${result.removed} removed, embeddings ${result.vector ? "on" : "off (no pgvector)"}, data ${result.version || "unknown"}`);
    return db.close();
  })
  .catch(async error => {
    console.error(error.message);
    await db.close().catch(() => {});
    process.exit(1);
  });
