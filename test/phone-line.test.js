"use strict";
// A real phone line where the AI picks up: lib/phone-line.js (Twilio / Telnyx TwiML webhooks) and
// lib/booking-alerts.js (admin and driver alerts). Plays whole calls with the real call agent and place AI,
// with the phone company, SMS and database replaced by fakes.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const line = require("../lib/phone-line");
const alerts = require("../lib/booking-alerts");
const agent = require("../lib/call-agent");
const placeAi = require("../lib/place-ai");
const pricing = require("../public/ride-pricing");
const voiceAgent = require("../lib/voice-agent");
const sms = require("../lib/sms");

const BASE = "https://goride.example/api/voice/phone/twilio";
const ENV = { TWILIO_AUTH_TOKEN: "twilio-test-token", VOICE_BOOKING_WEBHOOK_SECRET: "x".repeat(40) };

function fakeServer(env = ENV, { smsFails = false, limited = false, bookResult } = {}) {
  const world = { codes: [], booked: [], logs: [] };
  world.deps = {
    env,
    normalizePhone: sms.normalizeNepalPhone,
    turn: (transcript, state, lang) => agent.handleCallTurn({ transcript, state, lang }, {
      understand: t => placeAi.understand({ text: t }, { limit: 5, llm: false }),
      quote: (v, a, b) => pricing.quote(v, { lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng })
    }),
    book: async (out, caller) => {
      world.booked.push({ ...out.booking, ...caller });
      return bookResult || { action: "booked", rideId: "R-42", fare: out.booking.fare, say: agent.bookedSay(out.state, { rideId: "R-42", fare: out.booking.fare }) };
    },
    seal: s => voiceAgent.sealState(s, env),
    open: t => voiceAgent.openState(t, env),
    sendCode: async (phone, code) => { if (smsFails) throw Object.assign(new Error("x"), { code: "SMS_DISABLED" }); world.codes.push({ phone, code }); },
    codeLimited: async () => limited,
    log: (event, detail) => world.logs.push({ event, ...detail })
  };
  return world;
}

/** The phone company posting one step: signs it the way Twilio does. */
function twilioPost(world, url, params) {
  const signature = line.twilioSignature(world.deps.env.TWILIO_AUTH_TOKEN, url, params);
  return line.handlePhoneWebhook({ provider: "twilio", url, headers: { "x-twilio-signature": signature }, params, rawBody: new URLSearchParams(params).toString() }, world.deps);
}

/** Follow a TwiML reply the way the phone company would: the Gather action URL is the next step. */
function nextUrl(body) {
  const m = /<Gather[^>]* action="([^"]+)"/.exec(body);
  return m ? m[1].replace(/&amp;/g, "&") : null;
}
function spoken(body) {
  return [...body.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map(m => m[1]).join(" ");
}

const CALL = { CallSid: "CA123", From: "+9779812345678", To: "+15550001111" };

async function callAndSay(world, lines) {
  let res = await twilioPost(world, BASE, CALL);
  const replies = [res];
  for (const l of lines) {
    const url = nextUrl(res.body);
    assert.ok(url, "the call should still be listening: " + res.body);
    res = await twilioPost(world, url, { ...CALL, ...l });
    replies.push(res);
  }
  return replies;
}

/* ------------------------------------------------------------- whole calls */

test("a Nepali caller books by voice and types the SMS code; the AI picks up, reads back, then books", async () => {
  const world = fakeServer();
  const [greet, confirm, code, booked] = await callAndSay(world, [
    { SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" },
    { SpeechResult: "हो" }
  ].concat([]));
  assert.equal(greet.status, 200);
  assert.match(greet.type, /xml/);
  assert.match(greet.body, /<Gather input="speech" language="ne-NP"/);
  assert.match(spoken(greet.body), /GoRide मा स्वागत छ/);
  assert.match(spoken(confirm.body), /Rani Mandir पछाडि बाट Traffic Chowk, बाइक, भाडा \d+ रुपैयाँ, नगद। बुक गरूँ\?/);
  assert.match(code.body, /<Gather input="dtmf" numDigits="6"/);
  assert.equal(world.codes.length, 1);
  assert.equal(world.codes[0].phone, "9812345678");
  assert.equal(world.booked.length, 0, "nothing is booked before the code");
  assert.equal(booked, undefined);

  const done = await twilioPost(world, nextUrl(code.body), { ...CALL, Digits: world.codes[0].code });
  assert.match(spoken(done.body), /बुक भयो। राइड नम्बर R-42/);
  assert.match(done.body, /<Hangup\/>$|<Hangup\/><\/Response>$/);
  assert.equal(world.booked.length, 1);
  assert.deepEqual({ pickup: world.booked[0].pickup, destination: world.booked[0].destination, vehicle: world.booked[0].vehicle, callerPhone: world.booked[0].callerPhone, callId: world.booked[0].callId },
    { pickup: "Rani Mandir", destination: "Traffic Chowk", vehicle: "Bike", callerPhone: "9812345678", callId: "CA123" });
});

test("a wrong code twice then right still books; three wrong codes end the call without booking", async () => {
  const world = fakeServer();
  const [, , codeStep] = await callAndSay(world, [{ SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" }, { SpeechResult: "हो" }]);
  const right = world.codes[0].code;
  const wrong = right === "000000" ? "111111" : "000000";
  let res = await twilioPost(world, nextUrl(codeStep.body), { ...CALL, Digits: wrong });
  assert.match(spoken(res.body), /कोड मिलेन/);
  res = await twilioPost(world, nextUrl(res.body), { ...CALL, Digits: wrong });
  const lastChance = nextUrl(res.body);
  const ok = await twilioPost(world, lastChance, { ...CALL, Digits: right });
  assert.match(spoken(ok.body), /बुक भयो/);

  const world2 = fakeServer();
  const [, , step2] = await callAndSay(world2, [{ SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" }, { SpeechResult: "हो" }]);
  const bad = world2.codes[0].code === "000000" ? "111111" : "000000";
  let r = await twilioPost(world2, nextUrl(step2.body), { ...CALL, Digits: bad });
  r = await twilioPost(world2, nextUrl(r.body), { ...CALL, Digits: bad });
  r = await twilioPost(world2, nextUrl(r.body), { ...CALL, Digits: bad });
  assert.match(spoken(r.body), /बुकिङ भएन/);
  assert.match(r.body, /<Hangup\/>/);
  assert.equal(world2.booked.length, 0);
});

test("an old keypad step can't be replayed to get more tries: the tries live in the sealed step URL", async () => {
  const world = fakeServer();
  const [, , codeStep] = await callAndSay(world, [{ SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" }, { SpeechResult: "हो" }]);
  const first = nextUrl(codeStep.body);
  const bad = world.codes[0].code === "000000" ? "111111" : "000000";
  const after = await twilioPost(world, first, { ...CALL, Digits: bad });
  const url2 = new URL(nextUrl(after.body));
  assert.notEqual(url2.searchParams.get("s"), new URL(first).searchParams.get("s"));
  const opened = voiceAgent.openState(url2.searchParams.get("s"), ENV);
  assert.equal(opened.pending.tries, 1);
  assert.equal(JSON.stringify(opened).includes(world.codes[0].code), false, "the code itself is never in the URL");
});

test("demo mode books on yes without a code when VOICE_TRUST_CALLER_ID=demo", async () => {
  const world = fakeServer({ ...ENV, VOICE_TRUST_CALLER_ID: "demo" });
  const [, , booked] = await callAndSay(world, [{ SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" }, { SpeechResult: "हो" }]);
  assert.match(spoken(booked.body), /बुक भयो/);
  assert.equal(world.codes.length, 0);
  assert.equal(world.booked.length, 1);
});

test("English callers, the vehicle change at read-back, and a no that starts over", async () => {
  const world = fakeServer();
  const replies = await callAndSay(world, [
    { SpeechResult: "Rani Mandir behind to Traffic Chowk" },
    { SpeechResult: "make it auto" },
    { SpeechResult: "no" }
  ]);
  assert.match(spoken(replies[2].body), /अटो|Auto/i);
  assert.equal(nextUrl(replies[3].body) !== null, true, "after no the call keeps listening");
  assert.equal(world.booked.length, 0);
});

test("silence twice hands the call to a person, dialling VOICE_HANDOFF_NUMBER when set", async () => {
  const world = fakeServer({ ...ENV, VOICE_HANDOFF_NUMBER: "+9779800000000" });
  const replies = await callAndSay(world, [{ SpeechResult: "" }, { SpeechResult: "" }]);
  const last = replies[2].body;
  assert.match(last, /<Dial>\+9779800000000<\/Dial>/);
  assert.equal(world.logs.some(l => l.event === "handoff" && l.reason === "silence"), true);

  const noNumber = fakeServer();
  const r2 = await callAndSay(noNumber, [{ SpeechResult: "I want to talk to a person" }]);
  assert.match(r2[1].body, /<Hangup\/>/);
  assert.doesNotMatch(r2[1].body, /<Dial>/);
});

test("when the booking can't be made (rider already has a ride), the caller is handed over", async () => {
  const world = fakeServer({ ...ENV, VOICE_TRUST_CALLER_ID: "demo" }, { bookResult: { action: "handoff", reason: "active_ride", say: "तपाईंको राइड पहिले नै चलिरहेको छ।" } });
  const replies = await callAndSay(world, [{ SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" }, { SpeechResult: "हो" }]);
  assert.match(spoken(replies[2].body), /पहिले नै/);
});

test("no SMS provider, or too many codes: nothing is booked and the caller is told", async () => {
  for (const opts of [{ smsFails: true }, { limited: true }]) {
    const world = fakeServer(ENV, opts);
    const replies = await callAndSay(world, [{ SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" }, { SpeechResult: "हो" }]);
    assert.match(spoken(replies[2].body), /बुकिङ भएन/);
    assert.equal(world.booked.length, 0);
  }
});

/* ----------------------------------------------------------------- safety */

test("a request without the phone company's signature, or with a tampered field, is refused", async () => {
  const world = fakeServer();
  const unsigned = await line.handlePhoneWebhook({ provider: "twilio", url: BASE, headers: {}, params: CALL, rawBody: "" }, world.deps);
  assert.equal(unsigned.status, 403);
  const sig = line.twilioSignature(ENV.TWILIO_AUTH_TOKEN, BASE, CALL);
  const tampered = await line.handlePhoneWebhook({ provider: "twilio", url: BASE, headers: { "x-twilio-signature": sig }, params: { ...CALL, From: "+9779800000001" }, rawBody: "" }, world.deps);
  assert.equal(tampered.status, 403);
  const unknown = await line.handlePhoneWebhook({ provider: "nope", url: BASE, headers: {}, params: CALL }, world.deps);
  assert.equal(unknown.status, 404);
  const notSetUp = await line.handlePhoneWebhook({ provider: "telnyx", url: BASE, headers: {}, params: CALL }, world.deps);
  assert.equal(notSetUp.status, 503);
});

test("Twilio's published example signature matches", () => {
  // From Twilio's webhook security docs.
  const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
  const params = { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" };
  assert.equal(line.twilioSignature("12345", url, params), "0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
});

test("Telnyx: an Ed25519-signed request is accepted, and an old or forged one is refused", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  const env = { ...ENV, TELNYX_PUBLIC_KEY: raw };
  const world = fakeServer(env);
  const rawBody = new URLSearchParams(CALL).toString();
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.sign(null, Buffer.from(ts + "|" + rawBody), privateKey).toString("base64");
  const url = "https://goride.example/api/voice/phone/telnyx";
  const ok = await line.handlePhoneWebhook({ provider: "telnyx", url, headers: { "telnyx-timestamp": ts, "telnyx-signature-ed25519": sig }, params: CALL, rawBody }, world.deps);
  assert.equal(ok.status, 200);
  assert.match(spoken(ok.body), /GoRide मा स्वागत छ/);
  const old = String(Number(ts) - 3600);
  const oldSig = crypto.sign(null, Buffer.from(old + "|" + rawBody), privateKey).toString("base64");
  const stale = await line.handlePhoneWebhook({ provider: "telnyx", url, headers: { "telnyx-timestamp": old, "telnyx-signature-ed25519": oldSig }, params: CALL, rawBody }, world.deps);
  assert.equal(stale.status, 403);
  const forged = await line.handlePhoneWebhook({ provider: "telnyx", url, headers: { "telnyx-timestamp": ts, "telnyx-signature-ed25519": sig }, params: CALL, rawBody: rawBody + "&x=1" }, world.deps);
  assert.equal(forged.status, 403);
});

test("a non-Nepali caller is told politely and nothing runs", async () => {
  const world = fakeServer();
  const res = await twilioPost(world, BASE, { ...CALL, From: "+15551234567" });
  assert.match(spoken(res.body), /नेपालको मोबाइल नम्बर/);
  assert.match(res.body, /<Hangup\/>/);
});

test("a step from another call or caller, or an expired step, ends the call", async () => {
  const world = fakeServer();
  const greet = await twilioPost(world, BASE, CALL);
  const otherCaller = await twilioPost(world, nextUrl(greet.body), { ...CALL, From: "+9779811111111", SpeechResult: "हो" });
  assert.match(spoken(otherCaller.body), /समय सकियो/);
  const otherCall = await twilioPost(world, nextUrl(greet.body), { ...CALL, CallSid: "CA999", SpeechResult: "हो" });
  assert.match(spoken(otherCall.body), /समय सकियो/);
  const noToken = await twilioPost(world, BASE + "?step=talk", { ...CALL, SpeechResult: "हो" });
  assert.match(spoken(noToken.body), /समय सकियो/);
});

test("speech that looks like markup is read out safely, never as TwiML", () => {
  assert.equal(line.xml(`<Dial>+1</Dial> & "x"`), "&lt;Dial&gt;+1&lt;/Dial&gt; &amp; &quot;x&quot;");
});

test("the sealed step URL stays well under phone-company URL limits", async () => {
  const world = fakeServer();
  const replies = await callAndSay(world, [{ SpeechResult: "रानी मन्दिर पछाडिबाट ट्राफिक चोक" }, { SpeechResult: "हो" }]);
  for (const r of replies) {
    const u = nextUrl(r.body);
    if (u) assert.ok(u.length < 3000, "URL length " + u.length);
  }
});

/* ------------------------------------------------------------- the alerts */

const RIDE = { rideId: "R-42", pickup: "Rani Mandir", destination: "Traffic Chowk", vehicle: "Bike", fare: 100, payment: "Cash",
  callerPhone: "9812345678", callerName: "Phone caller", offeredDrivers: ["9800000001", "9800000002"] };

test("the admin gets an SMS with the full ride, and a chat webhook with the rider's number masked", async () => {
  const sent = [];
  const posted = [];
  const out = await alerts.alertPhoneBooking(RIDE, {
    env: { ADMIN_ALERT_PHONES: "9801111111, 9802222222", ADMIN_ALERT_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/C" },
    sendSms: async m => { sent.push(m); },
    fetchImpl: async (url, init) => { posted.push({ url, body: JSON.parse(init.body) }); return { ok: true }; },
    log: () => {}
  });
  assert.deepEqual(out, { adminSms: 2, adminWebhook: true, driverSms: 0, failed: 0 });
  assert.match(sent[0].text, /GoRide phone booking R-42: Rani Mandir to Traffic Chowk, Bike, NPR 100, Cash\. Caller 9812345678\. Offered to 2 drivers\./);
  assert.match(posted[0].body.text, /98XXXX5678/);
  assert.doesNotMatch(posted[0].body.text, /9812345678/);
});

test("drivers get an SMS only when PHONE_BOOKING_DRIVER_SMS=on, and never the rider's number", async () => {
  const sent = [];
  const deps = env => ({ env, sendSms: async m => { sent.push(m); }, log: () => {} });
  await alerts.alertPhoneBooking(RIDE, deps({}));
  assert.equal(sent.length, 0);
  const out = await alerts.alertPhoneBooking(RIDE, deps({ PHONE_BOOKING_DRIVER_SMS: "on" }));
  assert.equal(out.driverSms, 2);
  assert.deepEqual(sent.map(m => m.to), ["9800000001", "9800000002"]);
  for (const m of sent) {
    assert.match(m.text, /Rani Mandir to Traffic Chowk, Bike, NPR 100 cash/);
    assert.doesNotMatch(m.text, /9812345678/);
  }
});

test("alerts never throw: a failed SMS or webhook is logged and the booking goes on", async () => {
  const logs = [];
  const out = await alerts.alertPhoneBooking({ ...RIDE, offeredDrivers: [] }, {
    env: { ADMIN_ALERT_PHONES: "9801111111", ADMIN_ALERT_WEBHOOK_URL: "https://discord.com/api/webhooks/1/x" },
    sendSms: async () => { throw Object.assign(new Error("down"), { code: "SMS_DISABLED" }); },
    fetchImpl: async () => ({ ok: false, status: 500 }),
    log: (...a) => logs.push(a.join(" "))
  });
  assert.equal(out.failed, 2);
  assert.match(logs.join("\n"), /SMS_DISABLED/);
});

test("the admin webhook only goes to Slack or Discord over https", async () => {
  assert.equal(alerts.webhookAllowed("https://hooks.slack.com/services/a"), true);
  assert.equal(alerts.webhookAllowed("https://discord.com/api/webhooks/1/x"), true);
  assert.equal(alerts.webhookAllowed("http://hooks.slack.com/services/a"), false);
  assert.equal(alerts.webhookAllowed("https://evil.example/hook"), false);
  let called = false;
  await alerts.alertPhoneBooking(RIDE, { env: { ADMIN_ALERT_WEBHOOK_URL: "https://evil.example/x" }, sendSms: async () => {}, fetchImpl: async () => { called = true; }, log: () => {} });
  assert.equal(called, false);
});
