"use strict";
// Book from a recorded call: lib/call-recording.js and POST /api/voice/recordings. Gemini's speech to text is
// faked; the place AI, the call agent and the booking path are real (the database is faked).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const rec = require("../lib/call-recording");
const agent = require("../lib/call-agent");
const placeAi = require("../lib/place-ai");
const pricing = require("../public/ride-pricing");
const sms = require("../lib/sms");

// A tiny valid WAV file (a short silence): the server never decodes audio, it only passes it to Gemini.
function wav(ms = 200) {
  const samples = 8 * ms;
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}

function multipart(fields, file) {
  const boundary = "----goride" + Math.random().toString(16).slice(2);
  const parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`), file.data, Buffer.from("\r\n"));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: "multipart/form-data; boundary=" + boundary };
}

/* ------------------------------------------------------------- reading uploads */

test("an upload is read from multipart (Automate), a raw body with query params, or JSON", () => {
  const audio = wav();
  const mp = multipart({ phone: "+977 9812345678", id: "Call_9812345678_20261220.mp3" }, { name: "Call_9812345678_20261220.mp3", type: "audio/mpeg", data: audio });
  const a = rec.readUpload({ contentType: mp.contentType, body: mp.body, query: new URLSearchParams() });
  assert.equal(a.mimeType, "audio/mpeg");
  assert.equal(a.phone, "+977 9812345678");
  assert.equal(a.id, "Call_9812345678_20261220.mp3");
  assert.deepEqual(Buffer.from(a.audio, "base64"), audio, "binary audio survives multipart parsing");

  const b = rec.readUpload({ contentType: "audio/x-m4a", body: audio, query: new URLSearchParams("phone=9812345678&id=r1") });
  assert.equal(b.mimeType, "audio/mp4");
  assert.equal(b.id, "r1");

  const c = rec.readUpload({ contentType: "application/json", body: Buffer.from(JSON.stringify({ audio: audio.toString("base64"), mimeType: "audio/wav", phone: "9812345678", id: "r2", lang: "en" })), query: new URLSearchParams() });
  assert.equal(c.lang, "en");
  assert.equal(c.mimeType, "audio/wav");

  // A file with no Content-Type still works from its extension.
  const d = multipart({ phone: "9812345678" }, { name: "rec.m4a", type: "application/octet-stream", data: audio });
  assert.equal(rec.readUpload({ contentType: d.contentType, body: d.body, query: new URLSearchParams() }).mimeType, "audio/mp4");
});

test("unreadable uploads are refused with a reason the phone can log", () => {
  const amr = multipart({ phone: "9812345678", id: "x" }, { name: "call.amr", type: "audio/amr", data: wav() });
  assert.throws(() => rec.readUpload({ contentType: amr.contentType, body: amr.body, query: new URLSearchParams() }), { code: "BAD_AUDIO", status: 415 });
  const big = Buffer.alloc(rec.MAX_UPLOAD_BYTES + 1);
  assert.throws(() => rec.readUpload({ contentType: "audio/mpeg", body: big, query: new URLSearchParams("phone=9812345678&id=x") }), { code: "AUDIO_TOO_LARGE" });
  assert.throws(() => rec.readUpload({ contentType: "audio/mpeg", body: wav(), query: new URLSearchParams("phone=9812345678") }), { code: "BAD_UPLOAD" });
  const noFile = multipart({ phone: "9812345678", id: "x" });
  assert.throws(() => rec.readUpload({ contentType: noFile.contentType, body: noFile.body, query: new URLSearchParams() }), { code: "BAD_UPLOAD" });
});

/* --------------------------------------------------------------- processing */

function world({ heard, sttError } = {}) {
  const w = { sms: [], admin: [], booked: [] };
  w.deps = {
    normalizePhone: sms.normalizeNepalPhone,
    transcribe: async () => { if (sttError) throw Object.assign(new Error("x"), { code: sttError }); return { transcript: heard }; },
    firstTurn: (t, lang) => agent.handleCallTurn({ transcript: t, state: null, lang }, {
      understand: text => placeAi.understand({ text }, { limit: 5, llm: false }),
      quote: (v, a, b) => pricing.quote(v, { lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng })
    }),
    book: async (out, caller) => { w.booked.push({ ...out.booking, ...caller }); return { action: "booked", rideId: "R-9", fare: out.booking.fare }; },
    sendSms: async m => { w.sms.push(m); },
    alertAdmin: async t => { w.admin.push(t); },
    log: () => {}
  };
  return w;
}
const UPLOAD = { audio: "AAAA", mimeType: "audio/mpeg", phone: "9812345678", id: "Call_001.mp3", lang: "ne" };

test("a clear recording books the trip under the caller's number; the alerts come from the booking path", async () => {
  const w = world({ heard: "रानी मन्दिर पछाडिबाट ट्राफिक चोक, बाइक" });
  const out = await rec.handleRecording(UPLOAD, w.deps);
  assert.equal(out.status, 200);
  assert.equal(out.body.action, "booked");
  assert.equal(out.body.rideId, "R-9");
  assert.deepEqual({ p: w.booked[0].pickup, d: w.booked[0].destination, v: w.booked[0].vehicle, phone: w.booked[0].callerPhone, id: w.booked[0].callId },
    { p: "Rani Mandir", d: "Traffic Chowk", v: "Bike", phone: "9812345678", id: "rec:Call_001.mp3" });
  assert.equal(w.sms.length, 0, "the receipt SMS is sent by the booking itself");
});

test("an unclear recording books nothing, SMSes the rider to call again, and tells the admin what was heard", async () => {
  for (const heard of ["", "मलाई त्यता जानु छ", "I need to go to Koshi Hospital"]) {
    const w = world({ heard });
    const out = await rec.handleRecording(UPLOAD, w.deps);
    assert.equal(out.status, 200, heard);
    assert.equal(out.body.action, "unclear", heard);
    assert.equal(w.booked.length, 0);
    assert.equal(w.sms.length, 1);
    assert.equal(w.sms[0].to, "9812345678");
    assert.match(w.sms[0].text, /prasta sunina/);
    assert.equal(w.sms[0].idempotencyKey, "rec-unclear:Call_001.mp3", "an upload retried twice sends one SMS");
    assert.match(w.admin[0], /9812345678 could not be booked/);
  }
});

test("when the booking can't go ahead (rider already has a ride), the rider and admin are told", async () => {
  const w = world({ heard: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" });
  w.deps.book = async () => ({ action: "handoff", reason: "active_ride" });
  const out = await rec.handleRecording(UPLOAD, w.deps);
  assert.equal(out.body.action, "handoff");
  assert.match(w.sms[0].text, /team le chhito phone garchha/);
  assert.match(w.admin[0], /active_ride/);
});

test("Gemini busy or not set up: the phone keeps the recording and tries again; a bad number is refused", async () => {
  assert.equal((await rec.handleRecording(UPLOAD, world({ sttError: "STT_BUSY" }).deps)).status, 429);
  assert.equal((await rec.handleRecording(UPLOAD, world({ sttError: "STT_NOT_CONFIGURED" }).deps)).status, 503);
  const w = world({ heard: "x" });
  assert.equal((await rec.handleRecording({ ...UPLOAD, phone: "+1 555 0100" }, w.deps)).status, 400);
  assert.equal(w.sms.length, 0);
});

/* -------------------------------------------------------------- the route */

const fakeClient = {
  query: async (sql, args) => {
    if (/insert into rides/.test(sql)) return { rowCount: 1, rows: [{ id: args[0], pickup: args[2], destination: args[3], vehicle: args[4], fare: args[6], status: "searching" }] };
    if (/from rides where id = \$1 for update/.test(sql)) return { rowCount: 1, rows: [{ id: "R1", status: "searching", vehicle: "Bike", pickup: "Rani Mandir", pickup_lat: 26.45, pickup_lng: 87.27, dispatch_round: 0 }] };
    if (/count\(\*\)::int as total/.test(sql)) return { rowCount: 1, rows: [{ total: 0 }] };
    if (/for update skip locked/.test(sql)) return { rowCount: 1, rows: [{ phone: "9800000001" }] };
    if (/select l\.phone, l\.name/.test(sql)) {
      return { rowCount: 1, rows: [{ phone: "9800000001", name: "D", lat: 26.451, lng: 87.271, vehicle: "Bike", gender: "male", online: true, active_rides: 0,
        average_rating: 5, rating_count: 1, completed_trips: 1, assigned_trips: 1, accepted_offers: 1, responded_offers: 1, last_seen_min: 1 }] };
    }
    if (/insert into ride_offers/.test(sql)) return { rowCount: 1, rows: [{ driver_phone: "9800000001", expires_at: new Date() }] };
    return { rowCount: 0, rows: [] };
  }
};

async function server(t, heard) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "test", VERCEL: "1", SMS_PROVIDER: "mock", GEMINI_API_KEY: "test", DATABASE_URL: "postgresql://127.0.0.1:1/unused",
    DATABASE_URL_UNPOOLED: "", VOICE_RECORDING_UPLOAD_SECRET: "r".repeat(40), ADMIN_ALERT_PHONES: "9801111111", PHONE_BOOKING_DRIVER_SMS: "on"
  };
  t.after(() => {
    process.env = before;
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../db")];
  });
  const db = require("../db");
  const stt = require("../lib/call-stt");
  const sent = [];
  t.mock.method(db, "init", async () => {});
  t.mock.method(db, "query", async sql => /auth_rate_limits/.test(sql) ? { rowCount: 1, rows: [{ attempts: 1 }] } : { rowCount: 0, rows: [] });
  t.mock.method(db, "withClient", async fn => fn(fakeClient));
  t.mock.method(sms, "sendSms", async m => { sent.push(m); return { ok: true }; });
  t.mock.method(stt, "transcribe", async function ({ mimeType, timeoutMs }) {
    assert.equal(mimeType, "audio/mpeg");
    assert.equal(timeoutMs, 45000, "a whole call gets more time than one call-desk turn");
    assert.equal(arguments[0].model, "gemini-3.5-flash-lite", "a whole call uses the fast model");
    return { transcript: heard };
  });
  const srv = http.createServer(require("../server"));
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const base = "http://127.0.0.1:" + srv.address().port;
  const upload = async (secret = "r".repeat(40)) => {
    const mp = multipart({ phone: "9812345678", id: "Call_9812345678_01.mp3" }, { name: "Call_9812345678_01.mp3", type: "audio/mpeg", data: wav() });
    const res = await fetch(base + "/api/voice/recordings", { method: "POST", headers: { "Content-Type": mp.contentType, Authorization: "Bearer " + secret }, body: mp.body });
    return { status: res.status, body: await res.json() };
  };
  return { upload, sent };
}

test("POST /api/voice/recordings books a clear call and the admin, driver and rider get SMS", async t => {
  const { upload, sent } = await server(t, "रानी मन्दिर पछाडिबाट ट्राफिक चोक");
  const res = await upload();
  assert.equal(res.status, 200);
  assert.equal(res.body.action, "booked");
  assert.deepEqual(sent.map(m => m.to).sort(), ["9800000001", "9801111111", "9812345678"]);
});

test("POST /api/voice/recordings SMSes the rider when unclear, and needs the upload secret", async t => {
  const { upload, sent } = await server(t, "हेलो हेलो");
  assert.equal((await upload("wrong".repeat(8))).status, 401);
  const res = await upload();
  assert.equal(res.body.action, "unclear");
  assert.equal(sent.find(m => m.to === "9812345678").idempotencyKey, "rec-unclear:Call_9812345678_01.mp3");
  assert.match(sent.find(m => m.to === "9801111111").text, /could not be booked/);
});

test("Gemini speech to text: a slow answer is reported as a timeout, and the time limit can be raised", async () => {
  const stt = require("../lib/call-stt");
  const env = { GEMINI_API_KEY: "k" };
  const slow = async (url, init) => {
    assert.ok(init.signal, "the request has a time limit");
    throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
  };
  await assert.rejects(stt.transcribe({ audio: wav().toString("base64"), mimeType: "audio/wav", env, fetchImpl: slow, timeoutMs: 45000 }),
    { code: "STT_UNAVAILABLE", message: /longer than 45 seconds/ });
  const ok = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ transcript: "x".repeat(700) }) }] } }] }) });
  const out = await stt.transcribe({ audio: wav().toString("base64"), mimeType: "audio/wav", env, fetchImpl: ok, maxChars: 600 });
  assert.equal(out.transcript.length, 600);
  const turn = await stt.transcribe({ audio: wav().toString("base64"), mimeType: "audio/wav", env, fetchImpl: ok });
  assert.equal(turn.transcript.length, 400, "the call desk keeps its 400-character turns");
});

test("a Gemini failure on a recording is logged with its reason, and the phone is told to retry", async () => {
  const logs = [];
  const w = world({ sttError: "STT_UNAVAILABLE" });
  w.deps.log = (event, detail) => logs.push({ event, ...detail });
  const out = await rec.handleRecording(UPLOAD, w.deps);
  assert.equal(out.status, 503);
  assert.equal(out.body.retry, true);
  assert.equal(logs[0].event, "stt_failed");
  assert.equal(logs[0].code, "STT_UNAVAILABLE");
});

test("a recorded call uses its own model, which can be changed with GEMINI_RECORDING_MODEL", async () => {
  const models = require("../lib/gemini-models");
  assert.equal(models.recordingModel({}), "gemini-3.5-flash-lite");
  assert.equal(models.recordingModel({ GEMINI_RECORDING_MODEL: "gemini-3.6-flash" }), "gemini-3.6-flash");
  const stt = require("../lib/call-stt");
  let asked = "";
  const fetchImpl = async url => { asked = url; return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"transcript\":\"x\"}" }] } }] }) }; };
  await stt.transcribe({ audio: wav().toString("base64"), mimeType: "audio/wav", env: { GEMINI_API_KEY: "k" }, fetchImpl, model: "gemini-3.5-flash-lite" });
  assert.match(asked, /models\/gemini-3\.5-flash-lite:generateContent/);
  await stt.transcribe({ audio: wav().toString("base64"), mimeType: "audio/wav", env: { GEMINI_API_KEY: "k" }, fetchImpl });
  assert.match(asked, /models\/gemini-3\.6-flash:generateContent/, "the call desk keeps its model");
});

test("an unclear recording logs which place was missing, without the caller's words", async () => {
  const rec = require("../lib/call-recording");
  const logs = [];
  const out = await rec.handleRecording({ id: "x1", phone: "9800000001", audio: "a", mimeType: "audio/mp4", lang: "ne" }, {
    normalizePhone: p => p,
    transcribe: async () => ({ transcript: "Traffic Chowk bata kata jane" }),
    firstTurn: async () => ({ action: "listen", state: { pickup: { bookingName: "Traffic Chowk" }, destination: null, asking: "destination", options: [] } }),
    book: async () => { throw new Error("must not book"); },
    sendSms: async () => {}, alertAdmin: async () => {},
    log: (event, detail) => logs.push({ event, detail })
  });
  assert.equal(out.body.action, "unclear");
  const entry = logs.find(l => l.event === "unclear").detail;
  assert.deepEqual({ pickup: entry.pickup, destination: entry.destination, words: entry.words }, { pickup: "Traffic Chowk", destination: "not heard", words: 5 });
  assert.ok(!JSON.stringify(entry).includes("kata jane"));
});
