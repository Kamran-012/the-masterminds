const test = require("node:test");
const assert = require("node:assert/strict");
const shared = require("../lib/shared-rides");

const chowk = { lat: 26.4547, lng: 87.2748 };
const airport = { lat: 26.48139, lng: 87.26389 };
// 13:00 UTC is 18:45 in Nepal; 14:00 UTC is 19:45.
const evening = new Date("2026-12-20T13:00:00Z");
const night = new Date("2026-12-20T14:00:00Z");
const earlyMorning = new Date("2026-12-20T00:00:00Z"); // 5:45 AM Nepal

test("only autos and cars can be shared; each rider pays 30% less", () => {
  assert.equal(shared.canShare("Bike"), false);
  assert.equal(shared.canShare("Auto / E-rickshaw"), true);
  assert.equal(shared.canShare("Car"), true);
  assert.equal(shared.sharedFare(208), 146);
  assert.equal(shared.sharedFare(100), 70);
  assert.equal(shared.sharedFare(1), 1);
});

test("women-only sharing is offered at night (7 PM to 6 AM Nepal time) and needs sharing", () => {
  assert.equal(shared.isNight(evening), false);
  assert.equal(shared.isNight(night), true);
  assert.equal(shared.isNight(earlyMorning), true);
  assert.deepEqual(shared.readChoice({ shareRide: true, womenOnly: true }, "Car", night), { share: true, womenOnly: true });
  assert.deepEqual(shared.readChoice({ shareRide: true, womenOnly: true }, "Car", evening), { share: true, womenOnly: false });
  assert.deepEqual(shared.readChoice({ shareRide: false, womenOnly: true }, "Car", night), { share: false, womenOnly: false });
  assert.deepEqual(shared.readChoice({ shareRide: true, womenOnly: true }, "Bike", night), { share: false, womenOnly: false });
});

test("two rides share only when pickups and drop-offs are close", () => {
  const a = { pickup: chowk, destination: airport };
  assert.equal(shared.samePath(a, { pickup: { lat: 26.457, lng: 87.276 }, destination: { lat: 26.478, lng: 87.262 } }), true);
  assert.equal(shared.samePath(a, { pickup: { lat: 26.47, lng: 87.29 }, destination: airport }), false);
  assert.equal(shared.samePath(a, { pickup: chowk, destination: { lat: 26.50, lng: 87.30 } }), false);
  assert.equal(shared.samePath(a, { pickup: null, destination: airport }), false);
});
