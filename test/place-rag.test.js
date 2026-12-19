"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { embedKeys, cosine, DIMENSIONS, toVectorLiteral } = require("../lib/place-embedding");
const llm = require("../lib/place-llm");
const rag = require("../lib/place-rag");
const ai = require("../lib/place-ai");

const KEY_ENV = { GEMINI_API_KEY: "test-key" };

/** A fetch stand-in that answers like Gemini with the given JSON (or a function of the prompt). */
function gemini(answer, { status = 200, calls = [] } = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    const prompt = body.contents[0].parts[0].text;
    const value = typeof answer === "function" ? answer(prompt) : answer;
    return { ok: true, status, json: async () => ({ candidates: [{ content: { parts: [{ text: typeof value === "string" ? value : JSON.stringify(value) }] } }] }) };
  };
}

const idsInPrompt = (prompt, field) => {
  const section = prompt.split(`Field "${field}"`)[1].split("\nField ")[0];
  return [...section.matchAll(/id=(\S+?),/g)].map(m => m[1]);
};

/* -------------------------------- embedding -------------------------------- */

test("embeddings put spelling variants closer than different places", () => {
  const v = text => embedKeys(ai.searchKeys(text));
  const rani = v("Rani Mandir");
  assert.equal(rani.length, DIMENSIONS);
  assert.ok(Math.abs(Math.hypot(...rani) - 1) < 1e-3, "unit length");
  assert.ok(cosine(rani, v("rani mandeer")) > cosine(rani, v("Kali Mandir")));
  assert.ok(cosine(v("bhatbhateni"), v("bhatbhatni")) > 0.6);
  assert.ok(cosine(v("bhatbhateni"), v("airport")) < 0.3);
  assert.match(toVectorLiteral(rani), /^\[-?\d/);
  assert.deepEqual(embedKeys([]), new Array(DIMENSIONS).fill(0));
});

/* ------------------------------- LLM chooser ------------------------------- */

const mention = (field, ids) => ({ field, text: "x", relation: null, candidates: ids.map((id, i) => ({ id, name: id, category: "temple", score: 1 - i / 10 })) });

test("LLM: no key means no call", async () => {
  const calls = [];
  const out = await llm.choose("rani mandir", [mention("place", ["a"])], { env: {}, fetchImpl: gemini({}, { calls }) });
  assert.equal(out.used, false);
  assert.equal(out.error, "no_key");
  assert.equal(calls.length, 0);
});

test("LLM: a valid answer is accepted and the key goes in a header, not the URL", async () => {
  const calls = [];
  const out = await llm.choose("rani mandir bata airport", [mention("pickup", ["a", "b"]), mention("destination", ["c"])], {
    env: KEY_ENV,
    fetchImpl: gemini({ pickup: { id: "b", confidence: 0.83, reason: "ok" }, destination: { id: null, confidence: 0.1 } }, { calls })
  });
  assert.equal(out.used, true);
  assert.deepEqual(out.choices.pickup, { id: "b", confidence: 0.83, reason: "ok" });
  assert.equal(out.choices.destination.id, null);
  assert.equal(calls[0].headers["x-goog-api-key"], "test-key");
  assert.doesNotMatch(calls[0].url, /test-key/);
  assert.equal(calls[0].body.generationConfig.temperature, 0);
});

test("LLM: ids outside the field's candidates, bad confidence or junk are rejected", async () => {
  const run = answer => llm.choose("q", [mention("pickup", ["a"]), mention("destination", ["c"])], { env: KEY_ENV, fetchImpl: gemini(answer) });
  assert.equal((await run({ pickup: { id: "c", confidence: 0.9 }, destination: { id: "c", confidence: 0.9 } })).error, "bad_answer");
  assert.equal((await run({ pickup: { id: "zzz", confidence: 0.9 }, destination: { id: "c", confidence: 0.9 } })).error, "bad_answer");
  assert.equal((await run({ pickup: { id: "a", confidence: 7 }, destination: { id: "c", confidence: 0.9 } })).error, "bad_answer");
  assert.equal((await run({ pickup: { id: "a", confidence: 0.9 } })).error, "bad_answer");
  assert.equal((await run("not json")).error, "bad_answer");
});

test("LLM: HTTP errors, network errors and timeouts are reported, not thrown", async () => {
  const m = [mention("place", ["a"])];
  assert.equal((await llm.choose("q", m, { env: KEY_ENV, fetchImpl: gemini({}, { status: 503 }) })).error, "http_503");
  assert.equal((await llm.choose("q", m, { env: KEY_ENV, fetchImpl: async () => { throw new TypeError("fetch failed"); } })).error, "unreachable");
  const hang = (url, init) => new Promise((resolve, reject) => {
    const keepAlive = setTimeout(() => {}, 5000); // AbortSignal.timeout does not hold the event loop open
    init.signal.addEventListener("abort", () => { clearTimeout(keepAlive); reject(init.signal.reason); });
  });
  const out = await llm.choose("q", m, { env: { ...KEY_ENV, PLACE_LLM_TIMEOUT_MS: "500" }, fetchImpl: hang });
  assert.equal(out.error, "timeout");
  assert.equal(out.used, false);
});

/* ---------------------------------- RAG ---------------------------------- */

test("RAG without a database or key answers from memory with the rules", async () => {
  const out = await rag.understand({ text: "Rani Mandir pachhadi" }, {}, { env: {} });
  assert.equal(out.method, "rules");
  assert.equal(out.retrieval, "memory");
  assert.equal(out.llm.error, "no_key");
  assert.equal(out.place.name, "Rani Mandir");
  assert.equal(out.place.chosenBy, "rules");
  assert.match(out.place.candidates[0].id, /^(osm|curated):/);
  // Same answer as the sync rules path.
  assert.equal(ai.understand({ text: "Rani Mandir pachhadi" }).place.name, out.place.name);
});

test("RAG: the LLM chooses among the retrieved candidates and its confidence is returned as is", async () => {
  let asked = null;
  const fetchImpl = gemini(prompt => {
    asked = prompt;
    const pick = idsInPrompt(prompt, "pickup");
    const drop = idsInPrompt(prompt, "destination");
    return { pickup: { id: pick[1], confidence: 0.42, reason: "second fits better" }, destination: { id: drop[0], confidence: 0.97 } };
  });
  const out = await rag.understand({ text: "kali mandir najik bata airport" }, {}, { env: KEY_ENV, fetchImpl });
  assert.equal(out.method, "llm");
  assert.equal(out.llm.used, true);
  assert.ok(idsInPrompt(asked, "pickup").length <= 10, "at most ten candidates per field");
  assert.doesNotMatch(asked, /98\d{8}/, "no phone numbers in the prompt");
  // Low confidence stays low and is marked ambiguous, so the call system can hand over.
  assert.equal(out.pickup.chosenBy, "llm");
  assert.equal(out.pickup.confidence, 0.42);
  assert.equal(out.pickup.status, "ambiguous");
  assert.equal(typeof out.pickup.ruleConfidence, "number");
  assert.equal(out.pickup.candidates[0].id, idsInPrompt(asked, "pickup")[1], "the chosen candidate comes first");
  assert.equal(out.destination.name, "Biratnagar Airport");
  assert.equal(out.destination.status, "matched");
});

test("RAG: the LLM can say none fit", async () => {
  const fetchImpl = gemini({ place: { id: null, confidence: 0.05 } });
  const out = await rag.understand({ text: "rani mandir" }, {}, { env: KEY_ENV, fetchImpl });
  assert.equal(out.place.status, "not_found");
  assert.equal(out.place.confidence, 0.05);
  assert.equal(out.place.lat, null);
  assert.ok(out.place.candidates.length > 0, "candidates stay available for a person to pick");
});

test("RAG: a bad or slow LLM falls back to the rules answer", async () => {
  const fetchImpl = gemini({ place: { id: "osm:n1", confidence: 1 } }); // not a candidate
  const out = await rag.understand({ text: "bhatbhateni" }, {}, { env: KEY_ENV, fetchImpl });
  assert.equal(out.method, "rules");
  assert.equal(out.llm.error, "bad_answer");
  assert.equal(out.place.chosenBy, "rules");
  assert.match(out.place.name, /Bhat-?Bhateni/i);
  const off = await rag.understand({ text: "bhatbhateni" }, { llm: false }, { env: KEY_ENV, fetchImpl });
  assert.equal(off.llm.error, "disabled");
});

test("RAG: a database that errors is not fatal", async () => {
  const db = { query: async () => { throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }); } };
  rag.resetCapabilities();
  const out = await rag.understand({ text: "traffic chowk bata koshi hospital" }, {}, { db, env: {} });
  rag.resetCapabilities();
  assert.equal(out.retrieval, "memory");
  assert.equal(out.pickup.name, "Traffic Chowk");
  assert.equal(out.destination.name, "Koshi Hospital");
});

test("learning skips GPS-only pickups, far-off points and rides without a driver fix", async () => {
  const queries = [];
  const db = { query: async (sql, params) => { queries.push({ sql, params }); return { rows: [{ records: true, learned: true, vector: false, id: 9, n: 1 }], rowCount: 1 }; } };
  rag.resetCapabilities();
  assert.equal(await rag.learnFromRide(db, { id: "R1", pickup: "My current location", actual_pickup_lat: 26.45, actual_pickup_lng: 87.27 }), null);
  assert.equal(await rag.learnFromRide(db, { id: "R2", pickup: "Rani Mandir", actual_pickup_lat: null, actual_pickup_lng: null }), null);
  assert.equal(await rag.learnFromRide(db, { id: "R3", pickup: "Rani Mandir", pickup_lat: 26.47, pickup_lng: 87.28, actual_pickup_lat: 26.52, actual_pickup_lng: 87.28 }), null);
  assert.equal(queries.filter(q => /insert into place_learned/.test(q.sql)).length, 0);
  const id = await rag.learnFromRide(db, { id: "R4", pickup: "Rani Mandir", pickup_phrase: "rani mandir pachhadi gali", pickup_lat: 26.47, pickup_lng: 87.28, actual_pickup_lat: 26.4712, actual_pickup_lng: 87.2805 });
  assert.equal(id, 9);
  const insert = queries.find(q => /insert into place_learned/.test(q.sql));
  assert.equal(insert.params[0], "R4");
  assert.equal(insert.params[1], "rani mandir pachhadi gali");
  rag.resetCapabilities();
});

/* ------------------------- Postgres (opt-in, local) ------------------------- */

const TEST_DB = process.env.PLACE_RAG_TEST_DATABASE_URL;
test("Postgres retrieval, sync and learning", { skip: TEST_DB ? false : "set PLACE_RAG_TEST_DATABASE_URL to a throwaway database with the migrations applied" }, async () => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: TEST_DB, max: 2 });
  const db = { query: (sql, params) => pool.query(sql, params) };
  try {
    rag.resetCapabilities();
    const synced = await rag.syncRecords(db);
    assert.ok(synced.upserted > 1000);

    const out = await rag.understand({ text: "रानी मन्दिर पछाडि बाट bhatbhatni" }, { llm: false }, { db });
    assert.equal(out.retrieval, "postgres");
    assert.equal(out.pickup.name, "Rani Mandir");
    assert.match(out.destination.name, /Bhat-?Bhateni/i);

    // Teach a made-up phrase twice at the same spot; it becomes a candidate with its trip count.
    const phrase = "zebrapani gali test " + Date.now();
    await db.query("delete from place_learned where phrase like 'zebrapani gali test %'");
    const a = await rag.learnManual(db, { phrase, lat: 26.46101, lng: 87.27702 });
    const b = await rag.learnManual(db, { phrase, lat: 26.46112, lng: 87.27695 });
    assert.ok(a && b && a !== b);
    rag.resetCapabilities();
    const learned = await rag.understand({ text: phrase }, { llm: false }, { db });
    const top = learned.place.candidates[0];
    assert.match(top.id, /^learned:/);
    assert.equal(top.trips, 2);
    assert.equal(learned.place.radiusM, 50);
    await db.query("delete from place_learned where phrase like 'zebrapani gali test %'");
  } finally {
    rag.resetCapabilities();
    await pool.end();
  }
});

test("a place in the code but not yet synced to Postgres still wins over the database's other hits", async () => {
  // The database knows other chowks and "Bhattarai" places but not Bhatta Chowk (added to lib/biratnagar-landmarks.js).
  const ix = ai.index();
  const ids = ix.places.filter(p => /chowk|bhattarai/i.test(p.name) && !/bhatta chowk/i.test(p.name)).map(p => ai.publicId(p)).slice(0, 30);
  const db = {
    query: async sql => {
      if (/to_regclass/.test(sql)) return { rows: [{ records: true, learned: false, vector: false }] };
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: 1200 }] };
      if (/from place_records/.test(sql)) return { rows: ids.map(id => ({ id })) };
      return { rows: [] };
    }
  };
  rag.resetCapabilities();
  const out = await rag.understand({ text: "Bhatta chowk bata Rani Mandir" }, { llm: false }, { db });
  rag.resetCapabilities();
  assert.equal(out.retrieval, "postgres");
  assert.equal(out.pickup.name, "Bhatta Chowk");
  assert.equal(out.pickup.status, "matched");
});
