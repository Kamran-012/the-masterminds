"use strict";
// POST /api/voice/phone/twilio through server.js: signed form posts in, TwiML out, a ride saved and offered,
// and the admin, the offered driver and the rider told by SMS. The database is faked.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const line = require("../lib/phone-line");

const ORIGIN = "https://the-masterminds.vercel.app";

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

async function server(t, env = {}) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "test", VERCEL: "1", SMS_PROVIDER: "mock", GEMINI_API_KEY: "", DATABASE_URL: "postgresql://127.0.0.1:1/unused",
    DATABASE_URL_UNPOOLED: "", VOICE_BOOKING_WEBHOOK_SECRET: "v".repeat(40), TWILIO_AUTH_TOKEN: "tok", VOICE_PUBLIC_ORIGIN: ORIGIN, ...env
  };
  t.after(() => {
    process.env = before;
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../db")];
  });
  const db = require("../db");
  const sms = require("../lib/sms");
  const sent = [];
  t.mock.method(db, "init", async () => {});
  t.mock.method(db, "query", async sql => /auth_rate_limits/.test(sql) ? { rowCount: 1, rows: [{ attempts: 1 }] } : { rowCount: 0, rows: [] });
  t.mock.method(db, "withClient", async fn => fn(fakeClient));
  t.mock.method(sms, "sendSms", async m => { sent.push(m); return { ok: true }; });
  t.mock.method(sms, "sendOtp", async m => { sent.push({ to: m.to, text: "code " + m.code, code: m.code }); return { ok: true }; });
  const srv = http.createServer(require("../server"));
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const local = "http://127.0.0.1:" + srv.address().port;
  const post = async (pathAndQuery, params, sign = true) => {
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    if (sign) headers["X-Twilio-Signature"] = line.twilioSignature("tok", ORIGIN + pathAndQuery, params);
    const res = await fetch(local + pathAndQuery, { method: "POST", headers, body: new URLSearchParams(params).toString() });
    return { status: res.status, type: res.headers.get("content-type"), body: await res.text() };
  };
  return { post, sent };
}

const next = body => /<Gather[^>]* action="([^"]+)"/.exec(body)[1].replace(/&amp;/g, "&").replace(ORIGIN, "");
const CALL = { CallSid: "CAsrv1", From: "+9779812345678", To: "+15550001111" };

test("a whole call over HTTP: greet, read back, SMS code, booked; admin, driver and rider get SMS", async t => {
  const { post, sent } = await server(t, { ADMIN_ALERT_PHONES: "9801111111", PHONE_BOOKING_DRIVER_SMS: "on" });
  let r = await post("/api/voice/phone/twilio", CALL);
  assert.equal(r.status, 200);
  assert.match(r.type, /text\/xml/);
  assert.match(r.body, /स्वागत/);
  r = await post(next(r.body), { ...CALL, SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" });
  assert.match(r.body, /बुक गरूँ\?/);
  r = await post(next(r.body), { ...CALL, SpeechResult: "हो" });
  assert.match(r.body, /input="dtmf"/);
  const code = sent.find(m => m.code).code;
  r = await post(next(r.body), { ...CALL, Digits: code });
  assert.match(r.body, /बुक भयो। राइड नम्बर R\w+/);
  const to = sent.filter(m => !m.code).map(m => m.to).sort();
  assert.deepEqual(to, ["9800000001", "9801111111", "9812345678"]);
  assert.match(sent.find(m => m.to === "9801111111").text, /Rani Mandir to Traffic Chowk, Bike, NPR \d+, Cash\. Caller 9812345678\. Offered to 1 driver\./);
  assert.doesNotMatch(sent.find(m => m.to === "9800000001").text, /9812345678/);
});

test("unsigned posts are refused, and the route needs its public address set", async t => {
  const { post } = await server(t);
  assert.equal((await post("/api/voice/phone/twilio", CALL, false)).status, 403);
  const other = await server(t, { VOICE_PUBLIC_ORIGIN: "" });
  assert.equal((await other.post("/api/voice/phone/twilio", CALL)).status, 503);
});
