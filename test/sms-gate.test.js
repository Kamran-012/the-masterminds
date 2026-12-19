"use strict";
// Phone SMS gateway (SMS Gateway for Android): lib/sms-gate.js, SMS_PROVIDER=smsgate in lib/sms.js, POST /api/sms/gateway.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const { once } = require("node:events");
const smsGate = require("../lib/sms-gate");
const { sendSms, getSmsConfig } = require("../lib/sms");

const KEY = "test-signing-key-1234567890";
const sign = (raw, ts, key = KEY) => crypto.createHmac("sha256", key).update(raw + ts).digest("hex");
const received = (sender, message, extra = {}) => ({
  deviceId: "dev1", event: "sms:received", id: "evt1", webhookId: "wh1",
  payload: { messageId: "m-" + Math.random().toString(36).slice(2), message, sender, recipient: null, simNumber: 1, receivedAt: "2026-12-20T01:00:00+05:45", ...extra }
});

/* ------------------------------ signature ------------------------------ */

test("accepts the app's HMAC-SHA256 of body + timestamp, and nothing else", () => {
  const now = 1_800_000_000;
  const raw = JSON.stringify(received("+9779800000000", "GR help"));
  const ts = String(now);
  assert.equal(smsGate.verifySignature({ rawBody: raw, signature: sign(raw, ts), timestamp: ts, key: KEY, nowSeconds: now }), true);
  assert.equal(smsGate.verifySignature({ rawBody: Buffer.from(raw), signature: sign(raw, ts).toUpperCase(), timestamp: ts, key: KEY, nowSeconds: now }), true);
  assert.equal(smsGate.verifySignature({ rawBody: raw + " ", signature: sign(raw, ts), timestamp: ts, key: KEY, nowSeconds: now }), false, "body changed");
  assert.equal(smsGate.verifySignature({ rawBody: raw, signature: sign(raw, ts, "other-key-000000000"), timestamp: ts, key: KEY, nowSeconds: now }), false, "wrong key");
  assert.equal(smsGate.verifySignature({ rawBody: raw, signature: sign(raw, ts), timestamp: ts, key: KEY, nowSeconds: now + 301 }), false, "too old");
  assert.equal(smsGate.verifySignature({ rawBody: raw, signature: "abc", timestamp: ts, key: KEY, nowSeconds: now }), false, "malformed");
  assert.equal(smsGate.verifySignature({ rawBody: raw, signature: sign(raw, ts), timestamp: ts, key: "", nowSeconds: now }), false, "no key");
  assert.equal(smsGate.verifySignature({ rawBody: raw, signature: sign(raw, "x"), timestamp: "x", key: KEY, nowSeconds: now }), false, "bad timestamp");
});

/* ------------------------------ deciding ------------------------------ */

test("reads sms:received and nothing else", () => {
  const msg = smsGate.readReceived(received("+9779800000000", "GR help"));
  assert.equal(msg.sender, "+9779800000000");
  assert.equal(msg.text, "GR help");
  assert.equal(smsGate.readReceived({ event: "sms:sent", payload: { messageId: "a" } }), null);
  assert.equal(smsGate.readReceived({ event: "sms:received", payload: {} }), null);
  assert.equal(smsGate.readReceived(null), null);
});

test("the keyword must open the text as its own word", () => {
  assert.equal(smsGate.stripKeyword("GR Traffic Chowk bata Koshi Hospital bike"), "Traffic Chowk bata Koshi Hospital bike");
  assert.equal(smsGate.stripKeyword("goride: Rani Mandir bata Traffic Chowk"), "Rani Mandir bata Traffic Chowk");
  assert.equal(smsGate.stripKeyword("gr-Bargachhi bata airport"), "Bargachhi bata airport");
  assert.equal(smsGate.stripKeyword("GR"), "");
  assert.equal(smsGate.stripKeyword("gr8 to see you"), null);
  assert.equal(smsGate.stripKeyword("Great, see you at 5"), null);
  assert.equal(smsGate.stripKeyword("Khana khayau?"), null);
});

test("personal texts on the phone are dropped without reading the database", async () => {
  let asked = 0;
  const hasActiveRide = async () => { asked += 1; return true; };
  const drop = async (sender, text, extra) => smsGate.decide(smsGate.readReceived(received(sender, text, extra)), { hasActiveRide });
  assert.deepEqual(await drop("NABIL", "Your OTP is 482913"), { handle: false, reason: "not_a_mobile_sender" });
  assert.deepEqual(await drop("+9779800000000", "Bholi bhetaula"), { handle: false, reason: "no_keyword" });
  assert.deepEqual(await drop("9800000000", "Your code is 1234"), { handle: false, reason: "no_keyword" });
  assert.equal(asked, 0, "only a lone cancel word ever checks for a ride");
  for (const r of [await drop("NABIL", "x"), await drop("9800000000", "my secret text")]) {
    assert.equal(JSON.stringify(r).includes("secret"), false, "a reason never carries the text");
  }
});

test("GoRide texts are handed on with the keyword removed", async () => {
  const d = await smsGate.decide(smsGate.readReceived(received("+977 980-000-0000", "GR Traffic Chowk bata Koshi Hospital")));
  assert.deepEqual(d, { handle: true, from: "9800000000", text: "Traffic Chowk bata Koshi Hospital" });
  const help = await smsGate.decide(smsGate.readReceived(received("9800000000", "gr")));
  assert.equal(help.text, "help");
});

test("a lone 0 cancels only for a number with a ride waiting", async () => {
  const msg = smsGate.readReceived(received("9800000000", "0"));
  assert.deepEqual(await smsGate.decide(msg, { hasActiveRide: async () => false }), { handle: false, reason: "no_keyword" });
  assert.deepEqual(await smsGate.decide(msg, { hasActiveRide: async p => p === "9800000000" }), { handle: true, from: "9800000000", text: "0" });
  const chat = smsGate.readReceived(received("9800000000", "0 problem"));
  assert.equal((await smsGate.decide(chat, { hasActiveRide: async () => true })).handle, false);
});

test("with a SIM slot set, texts to the other SIM are dropped", async () => {
  const msg = smsGate.readReceived(received("9800000000", "GR help", { simNumber: 1 }));
  assert.deepEqual(await smsGate.decide(msg, { simNumber: 2 }), { handle: false, reason: "other_sim" });
  assert.equal((await smsGate.decide(msg, { simNumber: 1 })).handle, true);
});

test("replies that ask the rider to send again remind them of the keyword", () => {
  assert.match(smsGate.withKeywordHint("help", "GoRide: ..."), /Suru ma GR lekhnus/);
  assert.match(smsGate.withKeywordHint("ask", "GoRide: ..."), /GR /);
  assert.equal(smsGate.withKeywordHint("book", "GoRide: booked"), "GoRide: booked");
  assert.equal(smsGate.withKeywordHint("cancel", "GoRide: radda"), "GoRide: radda");
});

/* ------------------------------ sending ------------------------------ */

test("smsgate sends from the phone with Basic auth, +977 number, stable id and SIM slot", async () => {
  let request;
  const env = { NODE_ENV: "production", SMS_PROVIDER: "smsgate", SMSGATE_USERNAME: "USER1", SMSGATE_PASSWORD: "pass-word", SMSGATE_SIM_NUMBER: "2" };
  const fetchImpl = async (url, init) => { request = { url, ...init }; return { ok: true, status: 202, json: async () => ({ id: "gw-1", state: "Pending" }) }; };
  const out = await sendSms({ to: "9800000000", text: "GoRide: hello", idempotencyKey: "sms-reply:x", env, fetchImpl });
  assert.equal(request.url, "https://api.sms-gate.app/3rdparty/v1/messages");
  assert.equal(request.headers.authorization, "Basic " + Buffer.from("USER1:pass-word").toString("base64"));
  const body = JSON.parse(request.body);
  assert.deepEqual(body.phoneNumbers, ["+9779800000000"]);
  assert.equal(body.textMessage.text, "GoRide: hello");
  assert.equal(body.simNumber, 2);
  assert.match(body.id, /^[0-9a-f]{32}$/);
  assert.equal(request.body.includes("pass-word"), false, "password only in the header");
  assert.deepEqual(out, { provider: "smsgate", status: "pending", messageId: "gw-1", to: "9800000000" });

  let again;
  await sendSms({ to: "9800000000", text: "GoRide: hello", idempotencyKey: "sms-reply:x", env, fetchImpl: async (u, i) => { again = JSON.parse(i.body); return { ok: true, json: async () => ({}) }; } });
  assert.equal(again.id, body.id, "a retry reuses the id so the phone doesn't text twice");
});

test("smsgate refuses without credentials and reports HTTP errors", async () => {
  await assert.rejects(sendSms({ to: "9800000000", text: "x", env: { SMS_PROVIDER: "smsgate" }, fetchImpl: async () => { throw new Error("no call"); } }), { code: "SMS_NOT_CONFIGURED" });
  const env = { SMS_PROVIDER: "smsgate", SMSGATE_USERNAME: "u", SMSGATE_PASSWORD: "p" };
  await assert.rejects(sendSms({ to: "9800000000", text: "x", env, fetchImpl: async () => ({ ok: false, status: 401 }) }), { code: "SMS_PROVIDER_HTTP_ERROR" });
  await assert.rejects(sendSms({ to: "9800000000", text: "x", env, fetchImpl: async () => { throw new Error("down"); } }), { code: "SMS_PROVIDER_UNAVAILABLE" });
  assert.equal(getSmsConfig({ SMS_PROVIDER: "smsgate", SMSGATE_SIM_NUMBER: "9" }).smsgate.simNumber, null);
});

/* ------------------------------ the route ------------------------------ */

async function server(t, env = {}) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "production", VERCEL: "1", SMS_PROVIDER: "disabled", GEMINI_API_KEY: "",
    VOICE_BOOKING_WEBHOOK_SECRET: "x".repeat(40), DATABASE_URL: "postgresql://127.0.0.1:1/unused", DATABASE_URL_UNPOOLED: "",
    SMSGATE_WEBHOOK_SIGNING_KEY: KEY, ...env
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
  return (event, { ts = String(Math.floor(Date.now() / 1000)), signature } = {}) => {
    const raw = JSON.stringify(event);
    return fetch(base + "/api/sms/gateway", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Timestamp": ts, "X-Signature": signature ?? sign(raw, ts) },
      body: raw
    });
  };
}

test("POST /api/sms/gateway is closed until a signing key is set", async t => {
  const call = await server(t, { SMSGATE_WEBHOOK_SIGNING_KEY: "" });
  assert.equal((await call(received("9800000000", "GR help"))).status, 503);
});

test("POST /api/sms/gateway rejects a bad signature, with no Origin needed", async t => {
  const call = await server(t);
  assert.equal((await call(received("9800000000", "GR help"), { signature: "0".repeat(64) })).status, 401);
});

test("POST /api/sms/gateway answers 200 and drops personal texts without the database", async t => {
  const call = await server(t);
  for (const [sender, text, reason] of [["NABIL", "OTP 123456", "not_a_mobile_sender"], ["+9779800000000", "Bholi bhetaula", "no_keyword"]]) {
    const res = await call(received(sender, text));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, ignored: reason });
  }
  const other = await call({ event: "sms:delivered", payload: { messageId: "x" } });
  assert.deepEqual(await other.json(), { ok: true, ignored: "event" });
});

test("POST /api/sms/gateway asks the phone to retry a GoRide text while the database is down", async t => {
  const call = await server(t);
  const res = await call(received("9800000000", "GR Traffic Chowk bata Koshi Hospital"));
  assert.equal(res.status, 503);
});
