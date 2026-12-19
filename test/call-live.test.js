"use strict";
// Gemini Live as the call's voice: lib/call-live.js and POST /api/calls/live/token, /api/calls/live/quote.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const live = require("../lib/call-live");
const placeAi = require("../lib/place-ai");
const pricing = require("../public/ride-pricing");

const deps = {
  understand: text => placeAi.understand({ text }, { limit: 5, llm: false }),
  quote: (v, a, b) => pricing.quote(v, { lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng })
};

test("the instruction keeps GoRide in charge: quote first, read back, book only on yes, hand over when stuck", () => {
  const ne = live.systemInstruction("ne");
  assert.match(ne, /Speak Nepali/);
  assert.match(live.systemInstruction("mai"), /Maithili/);
  assert.match(live.systemInstruction("en"), /Speak English/);
  assert.match(ne, /call quote_trip .* before saying any place or fare/i);
  assert.match(ne, /book_ride only right after the caller clearly says yes/);
  assert.match(ne, /hand_over if the caller asks for a person/);
  assert.deepEqual(live.TOOLS[0].functionDeclarations.map(f => f.name), ["quote_trip", "book_ride", "hand_over"]);
});

test("quote_trip prices a trip only when both places are sure, in any script", async () => {
  const out = await live.quoteTrip({ pickup: "रानी मन्दिर पछाडि", destination: "ट्राफिक चोक", vehicle: "Car" }, deps);
  assert.equal(out.ok, true);
  assert.equal(out.pickup.name, "Rani Mandir");
  assert.equal(out.destination.name, "Traffic Chowk");
  assert.equal(out.vehicle, "Car");
  assert.ok(out.fare > 0);
  assert.equal(out.pickup.lat, undefined, "coordinates stay on the server");

  const unsure = await live.quoteTrip({ pickup: "Shiv Mandir", destination: "airport" }, deps);
  assert.equal(unsure.ok, false);
  assert.equal(unsure.pickup.status, "unsure");
  assert.ok(unsure.pickup.options.includes("Shiv Mandir near Koshi Hospital"));
  assert.equal(unsure.fare, undefined);

  const same = await live.quoteTrip({ pickup: "Traffic Chowk", destination: "Traffic Chowk" }, deps);
  assert.equal(same.ok, false);
  assert.match(same.problem, /same place/);
});

test("an option read out earlier resolves exactly on the next quote", async () => {
  const exact = text => text === "Shiv Mandir near Koshi Hospital" ? { name: text, lat: 26.45628, lng: 87.26826 } : null;
  const out = await live.quoteTrip({ pickup: "Shiv Mandir near Koshi Hospital", destination: "Biratnagar Airport" }, { ...deps, exact });
  assert.equal(out.ok, true);
  assert.equal(out.pickup.name, "Shiv Mandir near Koshi Hospital");
});

test("book_ride is refused without the caller's own clear yes, or with an unsure place or odd vehicle", async () => {
  const args = { pickup: "Rani Mandir", destination: "Traffic Chowk", vehicle: "Bike" };
  assert.deepEqual(await live.checkBooking(args, "एक छिन पर्खनुहोस्", deps), { ok: false, reason: "no_clear_yes" });
  assert.deepEqual(await live.checkBooking(args, "होइन", deps), { ok: false, reason: "no_clear_yes" });
  assert.deepEqual(await live.checkBooking(args, "", deps), { ok: false, reason: "no_clear_yes" });
  assert.deepEqual(await live.checkBooking({ ...args, vehicle: "Plane" }, "yes", deps), { ok: false, reason: "bad_vehicle" });
  assert.deepEqual(await live.checkBooking({ ...args, pickup: "Shiv Mandir" }, "हो", deps), { ok: false, reason: "places_not_sure" });
  const ok = await live.checkBooking(args, "हो, बुक गर्नुहोस्", deps);
  assert.equal(ok.ok, true);
  assert.equal(ok.pickup, "Rani Mandir");
  assert.equal((await live.checkBooking(args, "हँ", deps)).ok, true, "Maithili yes");
});

test("a Live token is one-use, short-lived and locked to the Live model; a rejected lock falls back to a plain token", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), key: init.headers["x-goog-api-key"] });
    if (calls.length === 1) return { ok: false, status: 400 };
    return { ok: true, status: 200, json: async () => ({ name: "auth_tokens/abc" }) };
  };
  const out = await live.createLiveToken({ env: { GEMINI_API_KEY: "k", GEMINI_LIVE_MODEL: "gemini-test-live" }, fetchImpl, now: Date.parse("2026-12-20T00:00:00Z") });
  assert.equal(out.token, "auth_tokens/abc");
  assert.equal(out.model, "gemini-test-live");
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/auth_tokens");
  assert.equal(calls[0].key, "k");
  assert.equal(calls[0].body.uses, 1);
  assert.equal(calls[0].body.expireTime, "2026-12-20T00:30:00.000Z");
  assert.deepEqual(calls[0].body.bidiGenerateContentSetup, { model: "models/gemini-test-live" });
  assert.equal(calls[1].body.bidiGenerateContentSetup, undefined);
  assert.equal(live.liveModel({}), live.DEFAULT_MODEL);
});

test("Live token errors say whether to fall back", async () => {
  await assert.rejects(live.createLiveToken({ env: {} }), { code: "LIVE_NOT_CONFIGURED" });
  await assert.rejects(live.createLiveToken({ env: { GEMINI_API_KEY: "k" }, fetchImpl: async () => ({ ok: false, status: 429 }) }), { code: "LIVE_BUSY" });
  await assert.rejects(live.createLiveToken({ env: { GEMINI_API_KEY: "k" }, fetchImpl: async () => { throw new Error("offline"); } }), { code: "LIVE_UNAVAILABLE" });
  await assert.rejects(live.createLiveToken({ env: { GEMINI_API_KEY: "k" }, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) }), { code: "LIVE_UNAVAILABLE" });
});

/* ------------------------------ the routes ------------------------------ */

async function server(t, env = {}) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "development", VERCEL: "", VERCEL_URL: "", GORIDE_PUBLIC_ORIGIN: "", SMS_PROVIDER: "disabled", GEMINI_API_KEY: "",
    DATABASE_URL: "postgresql://127.0.0.1:1/unused", DATABASE_URL_UNPOOLED: "", ...env
  };
  t.after(() => {
    process.env = before;
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../db")];
  });
  t.mock.method(require("../db"), "init", async () => { throw new Error("DB unavailable"); });
  const srv = http.createServer(require("../server"));
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const base = "http://127.0.0.1:" + srv.address().port;
  return { base, post: (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }) };
}

test("POST /api/calls/live/token: same site only, 503 with a fallback hint when Gemini isn't set up", async t => {
  const { base, post } = await server(t);
  assert.equal((await post("/api/calls/live/token", { lang: "ne" })).status, 403);
  const res = await post("/api/calls/live/token", { lang: "ne" }, { Origin: base });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).fallback, "steps");
});

test("POST /api/calls/live/token hands the page a token, the instruction and the tools, never the key", async t => {
  const { base, post } = await server(t, { GEMINI_API_KEY: "secret-key" });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).startsWith("https://generativelanguage.googleapis.com/")) return { ok: true, status: 200, json: async () => ({ name: "auth_tokens/xyz" }) };
    return realFetch(url, init);
  });
  const res = await post("/api/calls/live/token", { lang: "mai" }, { Origin: base });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.doesNotMatch(text, /secret-key/);
  const out = JSON.parse(text);
  assert.equal(out.token, "auth_tokens/xyz");
  assert.match(out.systemInstruction, /Maithili/);
  assert.equal(out.tools[0].functionDeclarations.length, 3);
});

test("POST /api/calls/live/quote answers without the database and books nothing", async t => {
  const { post } = await server(t);
  const res = await post("/api/calls/live/quote", { pickup: "Bargachhi", destination: "Nobel Medical College", vehicle: "Auto / E-rickshaw" });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.ok, true);
  assert.equal(out.destination.name, "Nobel Medical College");
  assert.ok(out.fare > 0);
});
