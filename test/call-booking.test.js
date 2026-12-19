"use strict";
// Booking by phone call: lib/call-agent.js (the conversation), lib/call-stt.js (Gemini speech to text),
// POST /api/calls/preview, /api/calls/transcribe and /api/voice/call-turn.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const agent = require("../lib/call-agent");
const stt = require("../lib/call-stt");
const placeAi = require("../lib/place-ai");
const pricing = require("../public/ride-pricing");

const deps = {
  understand: text => placeAi.understand({ text }, { limit: 5, llm: false }),
  quote: (v, a, b) => pricing.quote(v, { lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng })
};

async function talk(lang, turns) {
  let out = await agent.handleCallTurn({ transcript: "", lang }, deps);
  const said = [out];
  for (const t of turns) {
    out = await agent.handleCallTurn({ transcript: t, state: out.state, lang }, deps);
    said.push(out);
  }
  return said;
}

/* ------------------------------ the conversation ------------------------------ */

test("Nepali: a full trip in one sentence is read back with the fare and booked only on हो", async () => {
  const [greet, confirm, booked] = await talk("ne", ["रानी मन्दिर पछाडिबाट ट्राफिक चोक", "हो"]);
  assert.match(greet.say, /GoRide मा स्वागत छ/);
  assert.equal(confirm.action, "confirm");
  assert.match(confirm.say, /Rani Mandir पछाडि बाट Traffic Chowk, बाइक, भाडा \d+ रुपैयाँ, नगद। बुक गरूँ\?/);
  assert.equal(booked.action, "book");
  assert.deepEqual({ ...booked.booking, fare: undefined }, { pickup: "Rani Mandir", destination: "Traffic Chowk", pickupPhrase: booked.booking.pickupPhrase, vehicle: "Bike", fare: undefined });
  assert.equal(booked.booking.fare, confirm.state.fare);
  assert.match(agent.bookedSay(booked.state, { rideId: "R-1", fare: 100 }), /बुक भयो। राइड नम्बर R-1, भाडा 100 रुपैयाँ/);
});

test("Maithili speech books too (replies stay in Nepali)", async () => {
  const [, confirm, booked] = await talk("mai", ["हमरा बरगाछी स नोबेल जाइब", "हँ"]);
  assert.match(confirm.say, /Bargachhi Chowk बाट Nobel Medical College/);
  assert.equal(booked.action, "book");
  const roman = await talk("mai", ["hamra Bargachhi s Nobel jaib auto", "ho"]);
  assert.equal(roman[2].booking.vehicle, "Auto / E-rickshaw");
});

test("English: a missing pickup is asked for, the vehicle can change at the read-back, yes books", async () => {
  const [greet, ask, confirm, changed, booked] = await talk("en", ["I need to go to Koshi Hospital", "Rani Mandir", "make it auto please", "yes"]);
  assert.match(greet.say, /^Welcome to GoRide/);
  assert.equal(ask.action, "listen");
  assert.match(ask.say, /Going to Koshi Hospital\. Where should we pick you up\?/);
  assert.match(confirm.say, /From Rani Mandir to Koshi Hospital, by bike/);
  assert.match(changed.say, /by auto/);
  assert.ok(changed.state.fare > confirm.state.fare);
  assert.equal(booked.booking.vehicle, "Auto / E-rickshaw");
});

test("an unsure place is offered as three choices, the caller picks one by number, the sure end is kept", async () => {
  const [, choose, confirm] = await talk("ne", ["Shiv Mandir bata airport", "दोस्रो"]);
  assert.equal(choose.action, "listen");
  assert.match(choose.say, /पिकअप कुन हो\? पहिलो, .*; दोस्रो, Koshi Hospital नजिकको Shiv Mandir/);
  assert.equal(confirm.action, "confirm");
  assert.equal(confirm.state.pickup.bookingName, "Shiv Mandir near Koshi Hospital");
  assert.equal(confirm.state.destination.bookingName, "Biratnagar Airport");
  assert.equal(confirm.state.pickup.phrase, "", "an ordinal is not a place phrase to learn from");
});

test("no is a chance to start again; an unclear answer is asked once more, then a person takes over", async () => {
  const [, , restart] = await talk("ne", ["Traffic Chowk bata Koshi Hospital car", "होइन"]);
  assert.equal(restart.action, "listen");
  assert.equal(restart.state.pickup, null);
  const [, , unclear, handoff] = await talk("ne", ["Traffic Chowk bata Koshi Hospital", "हो होइन", "उम्म"]);
  assert.equal(unclear.action, "confirm");
  assert.equal(handoff.action, "handoff");
  assert.equal(handoff.reason, "unclear_confirmation");
});

test("a place GoRide can't find twice, or a request for a person, hands the call over", async () => {
  const lost = await talk("ne", ["mero sathi ko ghar", "tyahi gali ma"]);
  assert.equal(lost[1].action, "listen");
  assert.equal(lost[2].action, "handoff");
  assert.equal(lost[2].reason, "place_not_understood");
  const person = await talk("en", ["can I talk to a person"]);
  assert.equal(person[1].action, "handoff");
  assert.equal(person[1].reason, "asked_for_person");
  const manche = await talk("ne", ["मलाई मान्छेसँग कुरा गर्नु छ"]);
  assert.equal(manche[1].action, "handoff");
});

test("cancel ends the call with nothing booked", async () => {
  const [, out] = await talk("ne", ["cancel"]);
  assert.equal(out.action, "end");
  assert.equal(out.state.stage, "done");
});

test("a tampered state can't smuggle in a place or skip to booking", async () => {
  const forged = { v: 1, stage: "confirm", pickup: { bookingName: "X" }, destination: null, vehicle: "Plane", fare: "free" };
  const out = await agent.handleCallTurn({ transcript: "yes", state: forged, lang: "en" }, deps);
  assert.notEqual(out.action, "book");
  assert.equal(agent.checkState(forged).pickup, null);
  assert.equal(agent.checkState(forged).vehicle, "");
  assert.equal(agent.checkState({ stage: "weird" }).stage, "trip");
});

/* ------------------------------ speech to text ------------------------------ */

const AUDIO = Buffer.from("fake opus audio").toString("base64");

test("Gemini speech to text sends the recording inline and returns the transcript", async () => {
  let sent;
  const out = await stt.transcribe({
    audio: "data:audio/webm;codecs=opus;base64," + AUDIO, mimeType: "audio/webm;codecs=opus", lang: "mai",
    env: { GEMINI_API_KEY: "k" },
    fetchImpl: async (url, init) => {
      sent = { url, init: JSON.parse(init.body), key: init.headers["x-goog-api-key"] };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ transcript: "हमरा बरगाछी स नोबेल जाइब" }) }] } }] }) };
    }
  });
  assert.equal(out.transcript, "हमरा बरगाछी स नोबेल जाइब");
  assert.match(sent.url, /models\/gemini-3\.6-flash:generateContent$/);
  assert.deepEqual(sent.init.generationConfig.thinkingConfig, { thinkingLevel: "minimal" });
  assert.equal(sent.key, "k");
  assert.deepEqual(sent.init.contents[0].parts[1], { inline_data: { mime_type: "audio/webm", data: AUDIO } });
  assert.match(sent.init.contents[0].parts[0].text, /Maithili/);
});

test("speech to text says why it can't run, so the page falls back to the browser", async () => {
  await assert.rejects(stt.transcribe({ audio: AUDIO, mimeType: "audio/webm", env: {} }), { code: "STT_NOT_CONFIGURED" });
  const env = { GEMINI_API_KEY: "k" };
  await assert.rejects(stt.transcribe({ audio: AUDIO, mimeType: "audio/webm", env, fetchImpl: async () => ({ ok: false, status: 429 }) }), { code: "STT_BUSY" });
  await assert.rejects(stt.transcribe({ audio: AUDIO, mimeType: "audio/webm", env, fetchImpl: async () => { throw new Error("offline"); } }), { code: "STT_UNAVAILABLE" });
  await assert.rejects(stt.transcribe({ audio: AUDIO, mimeType: "video/mp4", env, fetchImpl: async () => assert.fail("no request") }), { code: "BAD_AUDIO" });
  await assert.rejects(stt.transcribe({ audio: "not base64!", mimeType: "audio/webm", env, fetchImpl: async () => assert.fail("no request") }), { code: "BAD_AUDIO" });
  await assert.rejects(stt.transcribe({ audio: "A".repeat(1.5 * 1024 * 1024), mimeType: "audio/webm", env, fetchImpl: async () => assert.fail("no request") }), { code: "AUDIO_TOO_LARGE" });
});

/* ------------------------------ the routes ------------------------------ */

async function server(t, env = {}) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "production", VERCEL: "1", SMS_PROVIDER: "disabled", GEMINI_API_KEY: "",
    VOICE_BOOKING_WEBHOOK_SECRET: "v".repeat(40), DATABASE_URL: "postgresql://127.0.0.1:1/unused", DATABASE_URL_UNPOOLED: "", ...env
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
  return (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
}

test("POST /api/calls/preview runs a whole practice call without the database and books nothing", async t => {
  const call = await server(t);
  let res = await call("/api/calls/preview", { transcript: "", lang: "ne" });
  let out = await res.json();
  assert.equal(res.status, 200);
  assert.match(out.say, /स्वागत/);
  out = await (await call("/api/calls/preview", { transcript: "Traffic Chowk bata Koshi Hospital", state: out.state, lang: "ne" })).json();
  assert.equal(out.action, "confirm");
  out = await (await call("/api/calls/preview", { transcript: "हो", state: out.state, lang: "ne" })).json();
  assert.equal(out.action, "booked");
  assert.equal(out.preview, true);
  assert.equal(out.rideId, "R-preview");
  assert.match(out.say, /राइड नम्बर R-preview/);
});

test("POST /api/calls/transcribe asks the page to fall back when Gemini isn't set up", async t => {
  const call = await server(t);
  const res = await call("/api/calls/transcribe", { audio: AUDIO, mimeType: "audio/webm" });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).fallback, "browser");
});

test("POST /api/calls/transcribe returns Gemini's transcript when the key is set", async t => {
  const call = await server(t, { GEMINI_API_KEY: "test-key" });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).startsWith("https://generativelanguage.googleapis.com/")) {
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"transcript\":\"from Rani Mandir to Traffic Chowk\"}" }] } }] }) };
    }
    return realFetch(url, init);
  });
  const res = await call("/api/calls/transcribe", { audio: AUDIO, mimeType: "audio/webm", lang: "en" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).transcript, "from Rani Mandir to Traffic Chowk");
  assert.equal((await call("/api/calls/transcribe", { audio: AUDIO, mimeType: "text/html" })).status, 400);
});

test("telephony provider routes are reachable server-to-server (no cross-site block)", async t => {
  const call = await server(t);
  // With the database down these answer 503, but never 403: phone providers send no Origin header.
  for (const path of ["/api/voice/call-turn", "/api/voice/turn", "/api/voice/voipbin/otp/start", "/api/voice/voipbin/otp/booking"]) {
    const res = await call(path, { callId: "c1", callerPhone: "9812345678", transcript: "" }, { Authorization: "Bearer " + "v".repeat(40) });
    assert.notEqual(res.status, 403, path);
  }
});
