"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");

// Same entry point Vercel loads, with the database down: place understanding must still answer.
async function server(t, settings = {}) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "production", VERCEL: "1", SMS_PROVIDER: "disabled",
    DATABASE_URL: "postgresql://127.0.0.1:1/unused", DATABASE_URL_UNPOOLED: "", GEMINI_API_KEY: "", ...settings
  };
  t.after(() => {
    process.env = before;
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../db")];
  });
  const init = t.mock.method(require("../db"), "init", settings.initImpl || (async () => { throw new Error("DB unavailable"); }));
  const srv = http.createServer(require("../server"));
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const base = "http://127.0.0.1:" + srv.address().port;
  return { init, call: (path, options) => fetch(base + path, options) };
}

const post = (body, headers = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body)
});

test("a server-to-server POST resolves a trip without the database or a sign-in", async t => {
  const { init, call } = await server(t);
  const res = await call("/api/places/understand", post({ text: "ट्राफिक चोकबाट कोशी अस्पताल" }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mode, "trip");
  assert.equal(body.pickup.name, "Traffic Chowk");
  assert.equal(body.destination.name, "Koshi Hospital");
  assert.match(body.attribution, /OpenStreetMap/);
  // The database was tried, failed, and the answer came from memory with the rules scorer.
  assert.equal(init.mock.callCount(), 1);
  assert.equal(body.retrieval, "memory");
  assert.equal(body.method, "rules");
  assert.equal(body.llm.used, false);
  assert.equal(body.llm.error, "no_key");
  assert.equal(body.pickup.chosenBy, "rules");
});

test("a database that hangs does not hold up the answer", async t => {
  const { call } = await server(t, { initImpl: () => new Promise(() => {}) });
  const started = Date.now();
  const res = await call("/api/places/understand", post({ text: "airport", llm: false }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.retrieval, "memory");
  assert.equal(body.llm.error, "disabled");
  assert.ok(Date.now() - started < 3000, "answered within the database wait");
});

test("learning needs the voice token, a phrase and a Biratnagar point", async t => {
  const { call } = await server(t, { VOICE_BOOKING_WEBHOOK_SECRET: "test-voice-secret" });
  const auth = { Authorization: "Bearer test-voice-secret" };
  const good = { phrase: "Rani Mandir pachhadi", lat: 26.4705, lng: 87.2812 };
  assert.equal((await call("/api/places/learn", post(good))).status, 401);
  assert.equal((await call("/api/places/learn", post(good, { Authorization: "Bearer nope" }))).status, 401);
  assert.equal((await call("/api/places/learn", { method: "GET", headers: auth })).status, 405);
  assert.equal((await call("/api/places/learn", post({ ...good, phrase: "" }, auth))).status, 400);
  assert.equal((await call("/api/places/learn", post({ ...good, lat: 27.7 }, auth))).status, 400);
  const down = await call("/api/places/learn", post(good, auth));
  assert.equal(down.status, 503);
  assert.match((await down.json()).error, /not available/);
});

test("GET works for quick checks and reports relations", async t => {
  const { call } = await server(t);
  const res = await call("/api/places/understand?text=" + encodeURIComponent("Rani Mandir pachhadi"));
  const body = await res.json();
  assert.equal(body.place.name, "Rani Mandir");
  assert.equal(body.place.relation.type, "behind");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("bad requests get clear errors", async t => {
  const { call } = await server(t);
  assert.equal((await call("/api/places/understand", post({}))).status, 400);
  assert.equal((await call("/api/places/understand", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{oops" })).status, 400);
  assert.equal((await call("/api/places/understand", { method: "DELETE" })).status, 405);
});

test("anonymous callers are rate limited, the voice service token is not", async t => {
  const { call } = await server(t, { VOICE_BOOKING_WEBHOOK_SECRET: "test-voice-secret" });
  let limited = null;
  for (let i = 0; i < 125 && !limited; i++) {
    const res = await call("/api/places/understand?text=airport");
    if (res.status === 429) limited = res;
  }
  assert.ok(limited, "the 121st anonymous request is refused");
  assert.equal(limited.headers.get("retry-after"), "60");
  const trusted = await call("/api/places/understand", post({ text: "airport" }, { Authorization: "Bearer test-voice-secret" }));
  assert.equal(trusted.status, 200);
  const wrong = await call("/api/places/understand", post({ text: "airport" }, { Authorization: "Bearer nope" }));
  assert.equal(wrong.status, 429);
});
