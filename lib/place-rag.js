"use strict";
/* Retrieval-augmented place understanding (docs/PLACE_AI.md, "How it decides").
 *
 *   plan mentions (rules)  ->  retrieve ~10 candidates per mention (Postgres
 *   pg_trgm + pgvector + learned trip points, or the in-memory index)  ->  rules
 *   score  ->  Gemini chooses only among the candidates  ->  answer.
 *
 * Every step degrades: no database -> memory retrieval; no key, timeout or bad
 * model answer -> rules choice. The response shape never changes. */

const ai = require("./place-ai");
const llm = require("./place-llm");
const { embedKeys, toVectorLiteral } = require("./place-embedding");

const BBOX = { south: 26.3, north: 26.7, west: 87.1, east: 87.5 };
const CANDIDATES_FOR_LLM = 10;
const LEARN_MAX_DRIFT_M = 3000;
const LOCATION_MAX_AGE_S = 120;

/* ------------------------------ capabilities ------------------------------ */

let capability = null;

/** Which tables and columns exist; cached for a minute per instance. */
async function capabilities(db, { fresh = false } = {}) {
  if (!fresh && capability && Date.now() - capability.checkedAt < 60000) return capability;
  const result = await db.query(
    `select to_regclass('public.place_records') is not null as records,
            to_regclass('public.place_learned') is not null as learned,
            exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'place_records' and column_name = 'embedding') as vector`
  );
  const row = result.rows[0];
  let count = 0;
  if (row.records) count = (await db.query("select count(*)::int as n from place_records")).rows[0].n;
  capability = { records: row.records, learned: row.learned, vector: row.vector, count, checkedAt: Date.now() };
  return capability;
}

function resetCapabilities() {
  capability = null;
}

/* -------------------------------- retrieval -------------------------------- */

let idIndex = null;
function idxOf(ix, id) {
  if (!idIndex || idIndex.ix !== ix) idIndex = { ix, map: new Map(ix.places.map(p => [ai.publicId(p), p.idx])) };
  return idIndex.map.get(id);
}

/** Candidate place indexes and learned points for one group of words, from Postgres. */
async function retrieveFromDb(db, cap, ix, content) {
  const keys = ai.searchKeys(content.map(t => t.raw).join(" "));
  if (!keys.length) return { idx: new Set(), learned: [] };
  const text = keys.join(" ");
  const idx = new Set();
  const trigram = await db.query(
    `select id from place_records
      where word_similarity($1, search_text) > 0.3
      order by word_similarity($1, search_text) desc, prior desc
      limit 30`,
    [text]
  );
  for (const row of trigram.rows) { const i = idxOf(ix, row.id); if (i !== undefined) idx.add(i); }
  const vectorText = cap.vector ? toVectorLiteral(embedKeys(keys)) : null;
  if (vectorText) {
    const nearest = await db.query(
      "select id from place_records where embedding is not null order by embedding <=> $1::vector limit 30",
      [vectorText]
    );
    for (const row of nearest.rows) { const i = idxOf(ix, row.id); if (i !== undefined) idx.add(i); }
  }
  let learned = [];
  if (cap.learned) {
    // Points within ~110 m with the same words are one learned place, weighted by trip count.
    const rows = await db.query(
      `select min(id) as id, min(phrase) as phrase, avg(lat) as lat, avg(lng) as lng, count(*)::int as trips
         from place_learned
        where word_similarity($1, search_text) > 0.5
        group by search_text, round(lat::numeric, 3), round(lng::numeric, 3)
        order by max(word_similarity($1, search_text)) desc, count(*) desc
        limit 5`,
      [text]
    );
    learned = rows.rows.map(row => ai.learnedPlace(ix, { id: Number(row.id), phrase: row.phrase, lat: Number(row.lat), lng: Number(row.lng), trips: row.trips }));
  }
  return { idx, learned };
}

/**
 * Rank every mention. Uses Postgres when its tables are loaded; tops up thin
 * results from memory so a sync gap never hides a place the index knows.
 */
async function rankAll(db, ix, planned, opts) {
  let cap = null;
  let retrieval = "memory";
  if (db) {
    try {
      cap = await capabilities(db);
      if (cap.records && cap.count > 0) retrieval = "postgres";
    } catch {
      cap = null;
    }
  }
  const ranked = {};
  for (const mention of planned.mentions) {
    const prefetched = new Map();
    if (retrieval === "postgres") {
      try {
        for (const content of ai.contentsOf(mention.analysis)) prefetched.set(content, await retrieveFromDb(db, cap, ix, content));
      } catch {
        retrieval = "memory"; // database went away mid-request
        prefetched.clear();
      }
    }
    const near = mention.field === "destination" ? opts.near || ranked.pickup?.ranked[0]?.place || null : opts.near;
    const rankFn = (content, o) => {
      const got = prefetched.get(content);
      if (!got) return ai.rankPlaces(ix, content, o);
      const fromDb = ai.rankPlaces(ix, content, { ...o, only: got.idx, extraPlaces: got.learned });
      if (fromDb.length >= 3) return fromDb;
      const seen = new Set(fromDb.map(r => r.place));
      return fromDb.concat(ai.rankPlaces(ix, content, o).filter(r => !seen.has(r.place))).sort((a, b) => b.score - a.score);
    };
    ranked[mention.field] = ai.rankMention(ix, mention.analysis, { ...opts, near }, rankFn);
  }
  return { ranked, retrieval };
}

/* --------------------------------- choosing --------------------------------- */

function llmCandidates(rankedMention) {
  return rankedMention.ranked.slice(0, CANDIDATES_FOR_LLM).map(r => ({
    id: ai.publicId(r.place),
    name: r.place.name,
    nameNe: r.place.ne || r.place.neAuto || null,
    category: r.place.cat,
    ward: r.place.ward || null,
    near: r.place.nearMajor?.name || null,
    trips: r.place.trips || null,
    score: Math.round(r.score * 100) / 100
  }));
}

/** Replace the rules decision in a Resolution with the model's choice. */
function applyChoice(resolution, rankedMention, choice, analysis, limit) {
  const out = { ...resolution, chosenBy: "llm", confidence: choice.confidence };
  if (choice.reason) out.reason = choice.reason;
  if (choice.id === null) {
    Object.assign(out, { status: "not_found", lat: null, lng: null, radiusM: null, name: null, nameNe: null, label: null, bookingName: null, ward: null });
    delete out.variants;
    return out;
  }
  const chosen = rankedMention.ranked.find(r => ai.publicId(r.place) === choice.id);
  const place = chosen.place;
  let radiusM = ai.RADIUS[place.cat] || 60;
  if (place.approx) radiusM += 250;
  if (analysis.relation) radiusM += ai.RELATION_EXTRA_M[analysis.relation.type] || 100;
  if (place.learnedId) radiusM = 50; // a learned point is where drivers actually stopped
  Object.assign(out, {
    status: choice.confidence >= 0.5 ? "matched" : "ambiguous",
    lat: place.lat, lng: place.lng, radiusM,
    name: place.name, nameNe: place.ne || place.neAuto || null, label: ai.labelOf(place), bookingName: place.bookingName,
    ward: place.ward || null
  });
  const order = [chosen, ...rankedMention.ranked.filter(r => r !== chosen)].slice(0, limit);
  out.candidates = order.map(r => ai.candidateOut(r, r === chosen ? null : chosen));
  return out;
}

/**
 * Full retrieval-augmented understanding.
 * deps: { db, env, fetchImpl } (db optional; env/fetchImpl for tests)
 */
async function understand(input = {}, options = {}, deps = {}) {
  const started = process.hrtime.bigint();
  const ix = ai.index();
  const opts = ai.normalizeOptions(options);
  const planned = ai.plan(ix, input);
  const { ranked, retrieval } = await rankAll(deps.db, ix, planned, opts);

  const results = {};
  for (const mention of planned.mentions) {
    const r = ranked[mention.field];
    results[mention.field] = ai.finalizeMention(ix, mention.text, mention.analysis, r.ranked, r.anchor, opts);
  }

  let llmInfo = { used: false, model: null, ms: null, error: "disabled" };
  if (options.llm !== false && planned.mentions.length) {
    const utterance = planned.input ?? planned.mentions.map(m => `${m.field}: ${m.text}`).join("; ");
    const asked = planned.mentions.map(m => ({
      field: m.field, text: m.text, relation: m.analysis.relation, candidates: llmCandidates(ranked[m.field])
    }));
    const answer = await llm.choose(utterance, asked, { env: deps.env, fetchImpl: deps.fetchImpl });
    llmInfo = { used: answer.used, model: answer.model, ms: answer.ms, error: answer.error };
    if (answer.used) {
      for (const mention of planned.mentions) {
        const choice = answer.choices[mention.field];
        if (choice) results[mention.field] = applyChoice(results[mention.field], ranked[mention.field], choice, mention.analysis, opts.limit);
      }
    }
  }
  const method = llmInfo.used ? "llm" : "rules";
  return ai.assemble(ix, planned, results, { method, retrieval, llm: llmInfo }, started);
}

/* --------------------------------- learning --------------------------------- */

const inBox = (lat, lng) => lat > BBOX.south && lat < BBOX.north && lng > BBOX.west && lng < BBOX.east;
// Pickups chosen on the map or by GPS carry no words worth learning.
const NOT_A_PHRASE = /^(my )?current location$|^previous pickup|pin$|^[\d\s.,°nsew-]+$/i;
const missingTable = error => error && (error.code === "42P01" || error.code === "42703");

async function insertLearned(db, { phrase, lat, lng, rideId = null, bookedRecordId = null, source }) {
  const cleanPhrase = String(phrase || "").trim().slice(0, 300);
  if (!cleanPhrase || NOT_A_PHRASE.test(cleanPhrase) || !inBox(lat, lng)) return null;
  const keys = ai.searchKeys(cleanPhrase);
  if (!keys.length) return null;
  const cap = await capabilities(db);
  if (!cap.learned) return null;
  const params = [rideId, cleanPhrase, keys.join(" "), lat, lng, bookedRecordId, source];
  const vectorSql = cap.vector ? ", embedding" : "";
  const vectorVal = cap.vector ? ", $8::vector" : "";
  if (cap.vector) params.push(toVectorLiteral(embedKeys(keys)));
  const result = await db.query(
    `insert into place_learned (ride_id, phrase, search_text, lat, lng, booked_record_id, source${vectorSql})
     values ($1, $2, $3, $4, $5, $6, $7${vectorVal})
     on conflict (ride_id) do nothing
     returning id`,
    params
  );
  return result.rows[0]?.id ? Number(result.rows[0].id) : null;
}

/** Driver started the trip: keep their GPS position as the actual pickup point if it is fresh. */
async function recordActualPickup(db, rideId, driverPhone) {
  try {
    const result = await db.query(
      `update rides r set actual_pickup_lat = l.lat, actual_pickup_lng = l.lng
         from driver_locations l
        where r.id = $1 and l.phone = $2 and l.updated_at > now() - make_interval(secs => $3)
          and r.actual_pickup_lat is null
       returning r.actual_pickup_lat`,
      [rideId, driverPhone, LOCATION_MAX_AGE_S]
    );
    return result.rowCount > 0;
  } catch (error) {
    if (missingTable(error)) return false;
    throw error;
  }
}

/** Trip completed: save the rider's pickup words with where the driver actually picked them up. */
async function learnFromRide(db, ride) {
  try {
    const lat = Number(ride.actual_pickup_lat);
    const lng = Number(ride.actual_pickup_lng);
    if (ride.actual_pickup_lat == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (ride.pickup_lat != null && ai.metres({ lat, lng }, { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) }) > LEARN_MAX_DRIFT_M) {
      return null; // GPS far from the booked pickup: more likely a bad fix than a lesson
    }
    return await insertLearned(db, { phrase: ride.pickup_phrase || ride.pickup, lat, lng, rideId: ride.id, source: "trip" });
  } catch (error) {
    if (missingTable(error)) return null;
    throw error;
  }
}

/** Manual lesson from the call system or an operator. */
async function learnManual(db, { phrase, lat, lng, rideId }) {
  return insertLearned(db, { phrase, lat: Number(lat), lng: Number(lng), rideId: rideId || null, source: "manual" });
}

/* ----------------------------------- sync ----------------------------------- */

/** Upsert the knowledge base into place_records; removes rows no longer in it. */
async function syncRecords(db) {
  const cap = await capabilities(db, { fresh: true });
  if (!cap.records) throw new Error("place_records does not exist: run the migrations first (npm run db:migrate).");
  const rows = ai.placeRecords();
  const version = ai.stats().osmTimestamp || ai.stats().generatedAt || null;
  const batch = 200;
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch).map(({ keys, ...row }) => ({
      ...row, data_version: version, embedding: cap.vector ? toVectorLiteral(embedKeys(keys)) : null
    }));
    await db.query(
      `insert into place_records (id, name, name_ne, booking_name, category, ward, area, lat, lng, near_landmark,
                                  variants, search_text, prior, source, approx, data_version${cap.vector ? ", embedding" : ""}, updated_at)
       select id, name, name_ne, booking_name, category, ward, area, lat, lng, near_landmark,
              variants, search_text, prior, source, approx, data_version${cap.vector ? ", embedding::vector" : ""}, now()
         from jsonb_to_recordset($1::jsonb) as x(
              id text, name text, name_ne text, booking_name text, category text, ward smallint, area text,
              lat double precision, lng double precision, near_landmark text, variants text[], search_text text,
              prior real, source text, approx boolean, data_version text, embedding text)
       on conflict (id) do update set
         name = excluded.name, name_ne = excluded.name_ne, booking_name = excluded.booking_name,
         category = excluded.category, ward = excluded.ward, area = excluded.area, lat = excluded.lat, lng = excluded.lng,
         near_landmark = excluded.near_landmark, variants = excluded.variants, search_text = excluded.search_text,
         prior = excluded.prior, source = excluded.source, approx = excluded.approx, data_version = excluded.data_version,
         ${cap.vector ? "embedding = excluded.embedding," : ""} updated_at = now()`,
      [JSON.stringify(chunk)]
    );
  }
  const removed = await db.query("delete from place_records where not (id = any($1::text[]))", [rows.map(r => r.id)]);
  resetCapabilities();
  return { upserted: rows.length, removed: removed.rowCount, vector: cap.vector, version };
}

module.exports = { understand, capabilities, resetCapabilities, recordActualPickup, learnFromRide, learnManual, syncRecords, applyChoice };
