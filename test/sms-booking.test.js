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

/* ---------------------------- SMS-only driver mode ---------------------------- */

test("driver SMS commands parse accept, skip, mode and offline", () => {
  assert.deepEqual(smsBooking.parseDriverCommand("1"), { type: "offer", action: "accept", rideId: null });
  assert.deepEqual(smsBooking.parseDriverCommand("2 R-12345"), { type: "offer", action: "decline", rideId: "R-12345" });
  assert.deepEqual(smsBooking.parseDriverCommand("SMS ON"), { type: "mode", enabled: true });
  assert.deepEqual(smsBooking.parseDriverCommand("sms off"), { type: "mode", enabled: false });
  assert.deepEqual(smsBooking.parseDriverCommand("OFFLINE"), { type: "offline" });
  assert.equal(smsBooking.parseDriverCommand("Traffic Chowk bata Koshi Hospital"), null);
  assert.equal(smsBooking.parseDriverCommand("3"), null);
});

test("an SMS offer names the ride, fare and reply keys, and fits one message", () => {
  const text = smsBooking.offerText({ id: "R-900", pickup: "Rani Mandir", destination: "Traffic Chowk", vehicle: "Auto / E-rickshaw", fare: 100 });
  assert.match(text, /Rani Mandir bata Traffic Chowk, Auto, NPR 100\. Reply 1 to accept, 2 to skip\. Offer R-900\./);
  assert.ok(text.length <= 300);
});

test("driver SMS mode toggles, accepts the latest offer, skips and handles errors", async () => {
  const calls = [];
  const deps = {
    setMode: async m => { calls.push(["mode", m]); return { blocked: false }; },
    setOffline: async phone => { calls.push(["offline", phone]); },
    latestOffer: async () => "R-900",
    acceptOffer: async o => {
      calls.push(["accept", o]);
      return { id: o.rideId, pickup: "Rani Mandir", destination: "Traffic Chowk", fare: 100, passenger_phone: "9800000000", passenger_name: "Sita" };
    },
    declineOffer: async o => { calls.push(["decline", o]); return { id: o.rideId, declined: true }; }
  };
  const on = await smsBooking.handleDriverSms({ from: "9811111111", text: "SMS ON" }, deps);
  assert.equal(on.action, "mode");
  assert.match(on.reply, /SMS mode ON/);
  assert.deepEqual(calls[0], ["mode", { phone: "9811111111", smsMode: true }]);
  const accepted = await smsBooking.handleDriverSms({ from: "9811111111", text: "1" }, deps);
  assert.equal(accepted.action, "accept");
  assert.equal(accepted.rideId, "R-900");
  assert.match(accepted.reply, /Passenger: Sita, 9800000000/);
  assert.deepEqual(calls.find(c => c[0] === "accept"), ["accept", { phone: "9811111111", rideId: "R-900" }]);
  const skipped = await smsBooking.handleDriverSms({ from: "9811111111", text: "2 R-900" }, deps);
  assert.equal(skipped.action, "decline");
  assert.match(skipped.reply, /Offer R-900 skip bhayo/);
  const none = await smsBooking.handleDriverSms({ from: "9811111111", text: "1" }, { ...deps, latestOffer: async () => null });
  assert.match(none.reply, /kunai ride offer chhaina/);
  const failed = await smsBooking.handleDriverSms({ from: "9811111111", text: "1" }, {
    ...deps, acceptOffer: async () => { throw new Error("This offer expired. Wait for the next available request."); }
  });
  assert.match(failed.reply, /This offer expired/);
  const offline = await smsBooking.handleDriverSms({ from: "9811111111", text: "OFFLINE" }, deps);
  assert.match(offline.reply, /offline bhayo/);
  assert.deepEqual(calls.find(c => c[0] === "offline"), ["offline", "9811111111"]);
  const blocked = await smsBooking.handleDriverSms({ from: "9811111111", text: "SMS ON" }, { ...deps, setMode: async () => ({ blocked: true }) });
  assert.match(blocked.reply, /approved hunu parchha/);
  const help = await smsBooking.handleDriverSms({ from: "9811111111", text: "dhanyabad" }, deps);
  assert.equal(help.action, "help");
});
