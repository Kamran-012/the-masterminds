const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const expiry = require("../lib/ride-expiry");

function deps(rows, extra = {}) {
  const calls = { sql: [], sms: [], admin: [] };
  return {
    calls,
    db: { query: async (sql, params) => { calls.sql.push({ sql, params }); return { rows }; } },
    sendSms: async m => { calls.sms.push(m); },
    alertAdmin: async (text, key) => { calls.admin.push({ text, key }); },
    env: {}, log: () => {}, ...extra
  };
}

test("rides search for 5 minutes by default; RIDE_SEARCH_MINUTES changes it within 1 to 120", () => {
  assert.equal(expiry.searchMinutes({}), 5);
  assert.equal(expiry.searchMinutes({ RIDE_SEARCH_MINUTES: "8" }), 8);
  assert.equal(expiry.searchMinutes({ RIDE_SEARCH_MINUTES: "0" }), 5);
  assert.equal(expiry.searchMinutes({ RIDE_SEARCH_MINUTES: "nope" }), 5);
  assert.equal(expiry.searchMinutes({ RIDE_SEARCH_MINUTES: "999" }), 120);
});

test("the SQL only cancels rides still searching past the limit, and withdraws their driver offers", () => {
  const sql = expiry.EXPIRE_SQL;
  assert.match(sql, /set status = 'cancelled'/);
  assert.match(sql, /where status = 'searching' and created_at < now\(\) - \(\$1::int \* interval '1 minute'\)/);
  assert.match(sql, /update ride_offers o set status = 'cancelled'[\s\S]*o\.status = 'offered'/);
});

test("an unanswered phone ride is cancelled, the rider gets one SMS and the admin one note", async () => {
  expiry.resetForTests();
  const d = deps([
    { id: "R1", passenger_phone: "9779800000001", booking_source: "phone", pickup: "Traffic Chowk", destination: "Koshi Hospital" },
    { id: "R2", passenger_phone: "9779800000002", booking_source: "app", pickup: "Bus Park", destination: "Main Road" }
  ], { env: { RIDE_SEARCH_MINUTES: "7" } });
  const out = await expiry.expireStaleRides(d, { force: true });
  assert.deepEqual(out.expired, ["R1", "R2"]);
  assert.deepEqual(d.calls.sql[0].params, [7, expiry.NOTE(7)]);
  assert.equal(d.calls.sms.length, 1, "app riders see the cancellation in the app; only phone riders get a text");
  assert.equal(d.calls.sms[0].to, "9779800000001");
  assert.equal(d.calls.sms[0].idempotencyKey, "ride-expired:R1");
  assert.match(d.calls.sms[0].text, /7 minet/);
  assert.equal(d.calls.admin.length, 1);
  assert.match(d.calls.admin[0].text, /2 rides cancelled because no driver accepted within 7 minutes/);
  assert.match(d.calls.admin[0].text, /R1 \(Traffic Chowk to Koshi Hospital, phone booking\)/);
  assert.doesNotMatch(d.calls.admin[0].text, /97798/, "no rider number in the admin note");
});

test("nothing stale: no SMS and no admin note", async () => {
  expiry.resetForTests();
  const d = deps([]);
  assert.deepEqual((await expiry.expireStaleRides(d, { force: true })).expired, []);
  assert.equal(d.calls.sms.length + d.calls.admin.length, 0);
});

test("polls run it at most every 15 seconds; bookings always run it", async () => {
  expiry.resetForTests();
  let t = 1_000_000;
  const d = deps([], { now: () => t });
  await expiry.expireStaleRides(d);
  t += 5000;
  assert.equal((await expiry.expireStaleRides(d)).skipped, true);
  await expiry.expireStaleRides(d, { force: true });
  t += 16000;
  await expiry.expireStaleRides(d);
  assert.equal(d.calls.sql.length, 3);
});

test("a database or SMS failure never breaks the poll or the booking", async () => {
  expiry.resetForTests();
  const broken = deps([]);
  broken.db.query = async () => { throw Object.assign(new Error("down"), { code: "ECONNRESET" }); };
  assert.deepEqual((await expiry.expireStaleRides(broken, { force: true })).expired, []);
  expiry.resetForTests();
  const d = deps([{ id: "R9", passenger_phone: "9779800000009", booking_source: "phone", pickup: "A", destination: "B" }]);
  d.sendSms = async () => { throw Object.assign(new Error("x"), { code: "SMS_DOWN" }); };
  d.alertAdmin = async () => { throw new Error("y"); };
  assert.deepEqual((await expiry.expireStaleRides(d, { force: true })).expired, ["R9"]);
});

test("the server expires stale rides on every poll and before every booking", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const state = server.slice(server.indexOf('route("GET", "/api/state"'));
  assert.ok(state.indexOf("await expireRides();") > -1 && state.indexOf("await expireRides();") < state.indexOf("openRideIds"));
  const phone = server.slice(server.indexOf("async function createPhoneBooking"));
  assert.ok(phone.indexOf("await expireRides(true);") < phone.indexOf("already has an active GoRide booking"));
  const app = server.slice(server.indexOf('"You already have a ride.') - 2500, server.indexOf('"You already have a ride.'));
  assert.match(app, /await expireRides\(true\);/);
});
