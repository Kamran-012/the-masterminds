"use strict";
// SMS booking from a basic phone (lib/sms-booking.js, POST /api/sms/inbound, POST /api/sms/preview).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const smsBooking = require("../lib/sms-booking");
const placeAi = require("../lib/place-ai");

const understand = text => placeAi.understand({ text }, { limit: 5, llm: false });
function fakes() {
  const booked = [];
  return {
    booked,
    deps: {
      understand,
      book: async b => { booked.push(b); return { rideId: "R-TEST1", fare: 100 }; },
      cancel: async () => ({ cancelled: true, rideId: "R-TEST1" })
    }
  };
}

test("a confident trip is booked with the booking names, vehicle and the rider's own words", async () => {
  const { deps, booked } = fakes();
  const out = await smsBooking.handleSms({ from: "9800000000", text: "Rani Mandir pachhadi bata Traffic Chowk auto", messageId: "m1" }, deps);
  assert.equal(out.action, "book");
  assert.equal(booked.length, 1);
  assert.deepEqual(
    { callId: booked[0].callId, pickup: booked[0].pickup, destination: booked[0].destination, vehicle: booked[0].vehicle },
    { callId: "sms:m1", pickup: "Rani Mandir", destination: "Traffic Chowk", vehicle: "Auto / E-rickshaw" }
  );
  assert.match(booked[0].pickupPhrase, /rani mandir/i);
  assert.match(out.reply, /Rani Mandir pachhadi bata Traffic Chowk samma, Auto NPR 100\. Ride ID R-TEST1/);
  assert.match(out.reply, /Radda garna 0/);
  assert.ok(out.reply.length <= 300);
});

test("Devanagari and Maithili requests book too, Bike by default", async () => {
  const { deps, booked } = fakes();
  assert.equal((await smsBooking.handleSms({ from: "9800000000", text: "ट्राफिक चोकबाट कोशी अस्पताल", messageId: "m2" }, deps)).action, "book");
  assert.equal((await smsBooking.handleSms({ from: "9800000000", text: "hamra Bargachhi s Nobel jaib", messageId: "m3" }, deps)).action, "book");
  assert.deepEqual(booked.map(b => [b.pickup, b.destination, b.vehicle]), [
    ["Traffic Chowk", "Koshi Hospital", "Bike"], ["Bargachhi Chowk", "Nobel Medical College", "Bike"]
  ]);
});

test("a missing end is asked for, and nothing is booked", async () => {
  const { deps, booked } = fakes();
  const dest = await smsBooking.handleSms({ from: "9800000000", text: "Koshi hospital jane", messageId: "m4" }, deps);
  assert.equal(dest.action, "ask");
  assert.match(dest.reply, /kaha bata\? Yesari pathaunus: <thau> bata Koshi Hospital/);
  const pick = await smsBooking.handleSms({ from: "9800000000", text: "Pushpalal chowk ma chhu", messageId: "m5" }, deps);
  assert.equal(pick.action, "ask");
  assert.match(pick.reply, /Pushpalal Chowk bata kaha jane/);
  assert.equal(booked.length, 0);
});

test("an unclear place lists choices; an unknown one hands over", async () => {
  const { deps, booked } = fakes();
  const unsure = await smsBooking.handleSms({ from: "9800000000", text: "Shiv Mandir bata airport", messageId: "m6" }, deps);
  assert.equal(unsure.action, "ask");
  assert.match(unsure.reply, /Pickup kun thau ho\? 1\) /);
  const lost = await smsBooking.handleSms({ from: "9800000000", text: "Thamel, Kathmandu", messageId: "m7" }, deps);
  assert.equal(lost.action, "handoff");
  assert.match(lost.reply, /thau bujhina/);
  assert.equal(booked.length, 0);
});

test("0 cancels, help explains, and booking errors become plain replies", async () => {
  const { deps } = fakes();
  assert.match((await smsBooking.handleSms({ from: "9800000000", text: "0", messageId: "m8" }, deps)).reply, /R-TEST1 radda bhayo/);
  assert.equal((await smsBooking.handleSms({ from: "9800000000", text: "help", messageId: "m9" }, deps)).reply, smsBooking.HELP_TEXT);
  const busy = await smsBooking.handleSms({ from: "9800000000", text: "Traffic Chowk bata Koshi Hospital", messageId: "m10" },
    { ...deps, book: async () => { throw Object.assign(new Error("busy"), { status: 409 }); } });
  assert.match(busy.reply, /arko ride chaliraheko/);
});

test("vehicle words are found in English, Nepali and Devanagari", () => {
  assert.equal(smsBooking.parseVehicle("Traffic Chowk bata airport car").vehicle, "Car");
  assert.equal(smsBooking.parseVehicle("tempo ma Rani jane").vehicle, "Auto / E-rickshaw");
  assert.equal(smsBooking.parseVehicle("बाइक चाहियो").vehicle, "Bike");
  assert.equal(smsBooking.parseVehicle("Traffic Chowk bata airport car").text, "Traffic Chowk bata airport");
});

/* ------------------------------- the routes ------------------------------- */

async function server(t) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "production", VERCEL: "1", SMS_PROVIDER: "disabled", GEMINI_API_KEY: "",
    VOICE_BOOKING_WEBHOOK_SECRET: "x".repeat(40), DATABASE_URL: "postgresql://127.0.0.1:1/unused", DATABASE_URL_UNPOOLED: ""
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

test("POST /api/sms/preview answers without the database and books nothing", async t => {
  const call = await server(t);
  const res = await call("/api/sms/preview", { text: "Rani Mandir pachhadi bata Traffic Chowk" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.preview, true);
  assert.equal(body.action, "book");
  assert.match(body.reply, /Bike NPR \d+\. Ride ID R-preview/);
});

test("POST /api/sms/inbound is reachable server-to-server (no cross-site block)", async t => {
  const call = await server(t);
  // With the database down the route answers 503 before checking the token, like /api/voice/bookings,
  // but it must not be rejected as a cross-site write: SMS gateways send no Origin header.
  const res = await call("/api/sms/inbound", { from: "9800000000", text: "help", messageId: "a", sendReply: false });
  assert.notEqual(res.status, 403);
});
