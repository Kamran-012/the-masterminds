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
  const help = await smsBooking.handleSms({ from: "9800000000", text: "help", messageId: "m9" }, deps);
  assert.equal(help.reply, smsBooking.HELP_TEXT);
  assert.match(help.reply, /STATUS/);
  assert.ok(help.reply.length <= 300);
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

test("STATUS replies with the ride state, driver name, phone and plate; no ride says so", async () => {
  const calls = [];
  const deps = {
    ...fakes().deps,
    status: async phone => {
      calls.push(phone);
      if (phone === "9800000000") {
        return { rideId: "R-900", status: "accepted", driverName: "Bikash", driverPhone: "9811111111", plate: "KO 1 PA 1234" };
      }
      return phone === "9800000001" ? { rideId: "R-901", status: "searching" } : null;
    }
  };
  const active = await smsBooking.handleSms({ from: "9800000000", text: "status", messageId: "s1" }, deps);
  assert.equal(active.action, "status");
  assert.equal(active.rideId, "R-900");
  assert.match(active.reply, /Ride R-900 status: accepted\. Driver: Bikash, 9811111111\. Plate: KO 1 PA 1234\./);
  assert.ok(active.reply.length <= 300);
  const searching = await smsBooking.handleSms({ from: "9800000001", text: "STATUS", messageId: "s2" }, deps);
  assert.match(searching.reply, /Ride R-901 status: searching\. Driver khojdai chhaun\./);
  const none = await smsBooking.handleSms({ from: "9800000002", text: "Status", messageId: "s3" }, deps);
  assert.equal(none.action, "status");
  assert.equal(none.rideId, null);
  assert.match(none.reply, /kunai active ride chhaina/);
  assert.deepEqual(calls, ["9800000000", "9800000001", "9800000002"]);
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

/* -------------------- SMS driver mode on the server (mocked DB) -------------------- */

const VOICE_SECRET = "sms-driver-tests-secret-at-least-32-chars";
const DRIVER_PHONE = "9811111111";
const RIDER_PHONE = "9800000000";

// Same mocked-database pattern as the other endpoint tests: db.init, db.query and db.withClient
// are replaced with a small SQL router, and lib/sms.sendSms only records the outgoing messages.
async function smsServer(t, routes) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "production", VERCEL: "1", SMS_PROVIDER: "disabled", GEMINI_API_KEY: "",
    VOICE_BOOKING_WEBHOOK_SECRET: VOICE_SECRET,
    DATABASE_URL: "postgresql://127.0.0.1:1/unused", DATABASE_URL_UNPOOLED: ""
  };
  t.after(() => {
    process.env = before;
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../db")];
  });
  const queries = [];
  const clientQueries = [];
  const handle = (log, sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ").trim();
    log.push({ sql: text, params });
    return Promise.resolve(routes(text.toLowerCase(), params) || { rowCount: 0, rows: [] });
  };
  const db = require("../db");
  t.mock.method(db, "init", async () => ({}));
  t.mock.method(db, "query", (sql, params) => handle(queries, sql, params));
  t.mock.method(db, "withClient", async fn => fn({ query: (sql, params) => handle(clientQueries, sql, params) }));
  const sent = [];
  t.mock.method(require("../lib/sms"), "sendSms", async message => {
    sent.push(message);
    return { provider: "mock", status: "simulated", to: message.to };
  });
  const srv = http.createServer(require("../server"));
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const base = "http://127.0.0.1:" + srv.address().port;
  const inbound = (body, headers = {}) => fetch(base + "/api/sms/inbound", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + VOICE_SECRET, ...headers },
    body: JSON.stringify({ sendReply: true, ...body })
  });
  return { inbound, sent, queries, clientQueries };
}

test("inbound SMS ON turns on SMS mode and the driver online for an approved driver", async t => {
  const { inbound, sent, queries } = await smsServer(t, sql => {
    if (sql.includes("select status from driver_applications")) return { rowCount: 1, rows: [{ status: "approved" }] };
    if (sql.includes("insert into driver_status")) return { rowCount: 1, rows: [] };
    if (sql.includes("from driver_locations where phone = $1")) return { rowCount: 1, rows: [{ "?column?": 1 }] };
    return null;
  });
  const res = await inbound({ from: DRIVER_PHONE, text: "SMS ON", messageId: "m-on" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, "mode");
  assert.match(body.reply, /SMS mode ON/);
  assert.equal(body.smsSent, true);
  const upsert = queries.find(q => q.sql.toLowerCase().includes("insert into driver_status"));
  assert.ok(upsert, "driver_status row is upserted");
  assert.match(upsert.sql, /sms_mode/);
  assert.deepEqual(upsert.params, [DRIVER_PHONE, true, true]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, DRIVER_PHONE);
  assert.match(sent[0].text, /SMS mode ON/);
  assert.equal(sent[0].idempotencyKey, "sms-reply:m-on");
});

test("inbound SMS ON warns a driver whose location is missing or older than 30 minutes", async t => {
  const { inbound } = await smsServer(t, sql => {
    if (sql.includes("select status from driver_applications")) return { rowCount: 1, rows: [{ status: "approved" }] };
    if (sql.includes("insert into driver_status")) return { rowCount: 1, rows: [] };
    if (sql.includes("from driver_locations where phone = $1")) return { rowCount: 0, rows: [] };
    return null;
  });
  const res = await inbound({ from: DRIVER_PHONE, text: "SMS ON", messageId: "m-on-stale" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, "mode");
  assert.match(body.reply, /location 30 minute bhanda purano chha/);
});

test("inbound SMS 1 accepts the latest offer and confirms the rider", async t => {
  const ride = {
    id: "R-900", status: "searching", passenger_phone: RIDER_PHONE, booking_source: "phone",
    voice_passenger_name: "Sita", pickup: "Rani Mandir", destination: "Traffic Chowk", fare: 100, vehicle: "Bike"
  };
  const { inbound, sent, clientQueries } = await smsServer(t, sql => {
    if (sql.includes("select status from driver_applications")) return { rowCount: 1, rows: [{ status: "approved" }] };
    if (sql.includes("select online from driver_status")) return { rowCount: 1, rows: [{ online: true }] };
    if (sql.includes("select ride_id from ride_offers where driver_phone")) return { rowCount: 1, rows: [{ ride_id: ride.id }] };
    if (sql.includes("and role = 'driver' limit 1")) return { rowCount: 1, rows: [{ name: "Bikash" }] };
    if (sql === "select * from rides where id = $1 for update") return { rowCount: 1, rows: [ride] };
    if (sql.includes("select phone from driver_status where phone = $1 and online for update")) return { rowCount: 1, rows: [{ phone: DRIVER_PHONE }] };
    if (sql.includes("select id from ride_offers where ride_id = $1 and driver_phone = $2 and status = 'offered'")) return { rowCount: 1, rows: [{ id: "1" }] };
    if (sql.includes("select id from rides where driver_phone = $1 and status in ('accepted'")) return { rowCount: 0, rows: [] };
    if (sql.includes("set status = 'accepted', driver_phone = $2")) return { rowCount: 1, rows: [{ ...ride, status: "accepted", driver_phone: DRIVER_PHONE }] };
    if (sql.includes("update ride_offers set status = case when driver_phone = $2")) return { rowCount: 1, rows: [] };
    if (sql.includes("insert into driver_status")) return { rowCount: 1, rows: [] };
    if (sql.includes("select pu.name as passenger_name")) return { rowCount: 1, rows: [{ passenger_name: "Sita", driver_name: "Bikash" }] };
    return null;
  });
  const res = await inbound({ from: DRIVER_PHONE, text: "1", messageId: "m-accept" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, "accept");
  assert.equal(body.rideId, "R-900");
  assert.match(body.reply, /Ride R-900 accepted/);
  assert.match(body.reply, /Passenger: Sita, 9800000000\. Fare NPR 100/);
  const driverSms = sent.find(m => m.to === DRIVER_PHONE);
  assert.ok(driverSms, "driver receives the acceptance reply");
  assert.equal(driverSms.idempotencyKey, "sms-reply:m-accept");
  const riderSms = sent.find(m => m.to === RIDER_PHONE);
  assert.ok(riderSms, "rider receives the confirmation SMS");
  assert.match(riderSms.text, /booking is confirmed.*Driver: Bikash/);
  const accepted = clientQueries.find(q => q.sql.includes("set status = 'accepted', driver_phone = $2"));
  assert.deepEqual(accepted.params, ["R-900", DRIVER_PHONE]);
  assert.ok(clientQueries.some(q => q.sql === "select * from rides where id = $1 for update"), "accept takes the ride lock");
});

test("inbound SMS 2 skips the offer and asks dispatch for the next driver", async t => {
  const ride = { id: "R-901", status: "searching", passenger_phone: RIDER_PHONE, booking_source: "app", pickup: "Rani Mandir", destination: "Traffic Chowk", fare: 120, vehicle: "Bike" };
  const { inbound, sent, queries, clientQueries } = await smsServer(t, sql => {
    if (sql.includes("select status from driver_applications")) return { rowCount: 1, rows: [{ status: "approved" }] };
    if (sql.includes("select online from driver_status")) return { rowCount: 1, rows: [{ online: true }] };
    if (sql.includes("select ride_id from ride_offers where driver_phone")) return { rowCount: 1, rows: [{ ride_id: ride.id }] };
    if (sql === "select id, status from rides where id = $1") return { rowCount: 1, rows: [{ id: ride.id, status: "searching" }] };
    if (sql.includes("with declined as")) return { rowCount: 1, rows: [{ ride_id: ride.id, driver_phone: DRIVER_PHONE }] };
    if (sql.startsWith("update ride_offers set status = 'expired'")) return { rowCount: 0, rows: [] };
    if (sql.includes("from rides where id = $1 for update")) return { rowCount: 1, rows: [{ ...ride, status: "accepted" }] };
    return null;
  });
  const res = await inbound({ from: DRIVER_PHONE, text: "2", messageId: "m-skip" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, "decline");
  assert.equal(body.rideId, "R-901");
  assert.match(body.reply, /Offer R-901 skip bhayo/);
  const driverSms = sent.find(m => m.to === DRIVER_PHONE);
  assert.equal(driverSms.idempotencyKey, "sms-reply:m-skip");
  const decline = queries.find(q => q.sql.includes("with declined as"));
  assert.deepEqual(decline.params, [ride.id, DRIVER_PHONE]);
  assert.ok(clientQueries.some(q => q.sql.startsWith("update ride_offers set status = 'expired'")), "dispatch runs after a skip");
});

test("dispatch sends an offer SMS to a driver in SMS mode", async t => {
  const { inbound, sent, clientQueries } = await smsServer(t, sql => {
    if (sql.includes("select id, status, fare from rides where voice_call_id")) return { rowCount: 0, rows: [] };
    if (sql.includes("select 1 from rides where passenger_phone = $1 and status in")) return { rowCount: 0, rows: [] };
    if (sql.startsWith("insert into rides")) {
      return { rowCount: 1, rows: [{ id: "R-DISPATCH1", pickup: "Rani Mandir", destination: "Traffic Chowk", vehicle: "Bike", fare: 100, status: "searching" }] };
    }
    if (sql.startsWith("update ride_offers set status = 'expired'")) return { rowCount: 0, rows: [] };
    if (sql.includes("from rides where id = $1 for update")) {
      return { rowCount: 1, rows: [{
        id: "R-DISPATCH1", status: "searching", vehicle: "Bike", pickup: "Rani Mandir", destination: "Traffic Chowk", fare: 100,
        pickup_lat: 26.472, pickup_lng: 87.278, requested_female_driver: false, dispatch_round: 0, passenger_phone: RIDER_PHONE
      }] };
    }
    if (sql.includes("select count(*)::int as total from ride_offers")) return { rowCount: 1, rows: [{ total: 0 }] };
    if (sql.includes("from driver_locations l")) {
      return { rowCount: 1, rows: [{
        phone: DRIVER_PHONE, name: "Bikash", lat: 26.471, lng: 87.281, vehicle: "Bike", gender: "male", online: true, sms_mode: true,
        active_rides: 0, average_rating: 4.5, rating_count: 10, completed_trips: 20, assigned_trips: 25,
        accepted_offers: 5, responded_offers: 10, last_seen_min: 10
      }] };
    }
    if (sql.includes("select phone from driver_status where phone = any($1::text[]) and online")) return { rowCount: 1, rows: [{ phone: DRIVER_PHONE }] };
    if (sql.startsWith("insert into ride_offers")) return { rowCount: 1, rows: [{ driver_phone: DRIVER_PHONE, expires_at: new Date(Date.now() + 20000).toISOString() }] };
    if (sql.includes("select phone from driver_status where phone = any($1::text[]) and sms_mode")) return { rowCount: 1, rows: [{ phone: DRIVER_PHONE }] };
    return null;
  });
  const res = await inbound({ from: RIDER_PHONE, text: "Rani Mandir pachhadi bata Traffic Chowk bike", messageId: "m-book" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, "book");
  assert.equal(body.rideId, "R-DISPATCH1");
  const offer = sent.find(m => m.to === DRIVER_PHONE);
  assert.ok(offer, "the SMS-mode driver gets the offer by SMS");
  assert.equal(offer.idempotencyKey, "driver-offer-sms:R-DISPATCH1:" + DRIVER_PHONE);
  assert.match(offer.text, /^GoRide: Rani Mandir bata Traffic Chowk, Bike, NPR \d+\. Reply 1 to accept, 2 to skip\. Offer R-DISPATCH1\.$/);
  const driverQuery = clientQueries.find(q => q.sql.includes("from driver_locations l"));
  assert.match(driverQuery.sql, /coalesce\(s\.sms_mode, false\)/);
  assert.match(driverQuery.sql, /interval '30 minutes'/);
});

test("inbound SMS STATUS returns the active ride with driver name, phone, plate and state", async t => {
  const { inbound, sent, queries } = await smsServer(t, sql => {
    if (sql.includes("from rides r") && sql.includes("left join driver_applications a")) {
      return { rowCount: 1, rows: [{ id: "R-900", status: "accepted", driver_phone: DRIVER_PHONE, driver_name: "Bikash", vehicle_number: "KO 1 PA 1234" }] };
    }
    return null;
  });
  const res = await inbound({ from: RIDER_PHONE, text: "STATUS", messageId: "m-status" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, "status");
  assert.equal(body.rideId, "R-900");
  assert.match(body.reply, /Ride R-900 status: accepted\. Driver: Bikash, 9811111111\. Plate: KO 1 PA 1234\./);
  const reply = sent.find(m => m.to === RIDER_PHONE);
  assert.ok(reply, "rider receives the status reply");
  assert.equal(reply.idempotencyKey, "sms-reply:m-status");
  const query = queries.find(q => q.sql.includes("left join driver_applications a"));
  assert.deepEqual(query.params, [RIDER_PHONE]);
  assert.match(query.sql, /status in \('searching','accepted','arrived','in_progress'\)/);
});

test("inbound SMS STATUS with no active ride says so", async t => {
  const { inbound } = await smsServer(t, () => ({ rowCount: 0, rows: [] }));
  const res = await inbound({ from: RIDER_PHONE, text: "STATUS", messageId: "m-status-none" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, "status");
  assert.equal(body.rideId, null);
  assert.match(body.reply, /kunai active ride chhaina/);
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
    ...deps, acceptOffer: async () => { throw Object.assign(new Error("This offer expired. Wait for the next available request."), { status: 409 }); }
  });
  assert.match(failed.reply, /This offer expired/);
  const crashed = await smsBooking.handleDriverSms({ from: "9811111111", text: "1" }, {
    ...deps, acceptOffer: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); }
  });
  assert.doesNotMatch(crashed.reply, /ECONNREFUSED|5432/);
  assert.match(crashed.reply, /Yo offer aile milena/);
  const offline = await smsBooking.handleDriverSms({ from: "9811111111", text: "OFFLINE" }, deps);
  assert.match(offline.reply, /offline bhayo/);
  assert.deepEqual(calls.find(c => c[0] === "offline"), ["offline", "9811111111"]);
  const blocked = await smsBooking.handleDriverSms({ from: "9811111111", text: "SMS ON" }, { ...deps, setMode: async () => ({ blocked: true }) });
  assert.match(blocked.reply, /approved hunu parchha/);
  const stale = await smsBooking.handleDriverSms({ from: "9811111111", text: "SMS ON" }, { ...deps, setMode: async () => ({ blocked: false, noLocation: true }) });
  assert.match(stale.reply, /location 30 minute bhanda purano chha/);
  const help = await smsBooking.handleDriverSms({ from: "9811111111", text: "dhanyabad" }, deps);
  assert.equal(help.action, "help");
});
