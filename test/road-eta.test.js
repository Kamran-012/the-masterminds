const test = require("node:test");
const assert = require("node:assert/strict");
const roadEta = require("../lib/road-eta");
const matching = require("../lib/matching");

const pickup = { lat: 26.4525, lng: 87.2718 };
const okFetch = body => async url => ({ ok: true, json: async () => ({ ...body, url }) });

test("road times come from one OSRM table request, driver rows to the pickup", async () => {
  let asked = "";
  const fetchImpl = async url => { asked = url; return { ok: true, json: async () => ({ code: "Ok", durations: [[300], [600]], distances: [[2500], [4100]] }) }; };
  const times = await roadEta.roadTimes(pickup, [{ phone: "a", lat: 26.46, lng: 87.28 }, { phone: "b", lat: 26.47, lng: 87.29 }],
    { vehicle: "Car", env: {}, fetchImpl });
  assert.match(asked, /^https:\/\/router\.project-osrm\.org\/table\/v1\/driving\/87\.271800,26\.452500;87\.280000,26\.460000;87\.290000,26\.470000\?sources=1;2&destinations=0&annotations=duration,distance$/);
  assert.deepEqual(times.get("a"), { minutes: 6, km: 2.5 });
  assert.deepEqual(times.get("b"), { minutes: 11, km: 4.1 });
});

test("bikes are a little faster than the car profile, autos slower", async () => {
  const fetchImpl = okFetch({ code: "Ok", durations: [[600]] });
  const bike = await roadEta.roadTimes(pickup, [{ phone: "a", lat: 26.46, lng: 87.28 }], { vehicle: "Bike", env: {}, fetchImpl });
  const auto = await roadEta.roadTimes(pickup, [{ phone: "a", lat: 26.46, lng: 87.28 }], { vehicle: "Auto / E-rickshaw", env: {}, fetchImpl });
  assert.equal(bike.get("a").minutes, 10); // 10 min * 0.85 + 1
  assert.equal(auto.get("a").minutes, 13); // 10 min * 1.15 + 1
});

test("any routing failure gives no road times, so matching falls back", async () => {
  const drivers = [{ phone: "a", lat: 26.46, lng: 87.28 }];
  const cases = [
    async () => { throw new Error("offline"); },
    async () => ({ ok: false, json: async () => ({}) }),
    okFetch({ code: "NoRoute" }),
    okFetch({ code: "Ok", durations: [[null]] })
  ];
  for (const fetchImpl of cases) {
    assert.equal((await roadEta.roadTimes(pickup, drivers, { env: {}, fetchImpl })).size, 0);
  }
  assert.equal((await roadEta.roadTimes(pickup, drivers, { env: { ROUTING_DISABLED: "true" }, fetchImpl: okFetch({ code: "Ok", durations: [[60]] }) })).size, 0);
  assert.equal((await roadEta.roadTimes(pickup, drivers, { env: { ROUTING_URL: "http://plain" }, fetchImpl: okFetch({ code: "Ok", durations: [[60]] }) })).size, 0);
  const slow = (url, { signal }) => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  assert.equal((await roadEta.roadTimes(pickup, drivers, { env: {}, fetchImpl: slow, timeoutMs: 20 })).size, 0);
});

test("a nearer driver across a slow road loses to a farther one on the right road", () => {
  const ride = { vehicle: "Bike", pickupLat: pickup.lat, pickupLng: pickup.lng };
  const base = { online: true, approved: true, rating: 4.5, activeRides: 0, vehicle: "Bike", lastSeenMin: 1 };
  const drivers = [
    { ...base, phone: "near", lat: 26.4550, lng: 87.2730 },  // ~300 m in a straight line
    { ...base, phone: "far", lat: 26.4590, lng: 87.2750 }    // ~800 m in a straight line
  ];
  assert.equal(matching.rankCandidates(ride, drivers)[0].phone, "near");
  const roadTimes = new Map([["near", { minutes: 12, km: 3.1 }], ["far", { minutes: 3, km: 0.9 }]]);
  const ranked = matching.rankCandidates(ride, drivers, { roadTimes });
  assert.equal(ranked[0].phone, "far");
  assert.equal(ranked[0].etaSource, "road");
  assert.equal(ranked[0].etaMinutes, 3);
});

test("a driver heading toward the pickup beats one heading away", () => {
  const ride = { vehicle: "Bike", pickupLat: pickup.lat, pickupLng: pickup.lng };
  const base = { online: true, approved: true, rating: 4.5, activeRides: 0, vehicle: "Bike", lastSeenMin: 1, lat: 26.4625, lng: 87.2718 };
  // Both 1.1 km north of the pickup; the pickup is due south (180 degrees).
  const ranked = matching.rankCandidates(ride, [{ ...base, phone: "away", headingDeg: 0 }, { ...base, phone: "toward", headingDeg: 180 }]);
  assert.deepEqual(ranked.map(r => r.phone), ["toward", "away"]);
  assert.equal(ranked[0].breakdown.heading, 1);
  assert.equal(ranked[1].breakdown.heading, 0);
  assert.equal(matching.headingScore({ lat: 26.46, lng: 87.27, headingDeg: null }, pickup, 1), 0.5);
});

test("bearing is measured clockwise from north", () => {
  assert.equal(Math.round(roadEta.bearingDeg({ lat: 26, lng: 87 }, { lat: 27, lng: 87 })), 0);
  assert.equal(Math.round(roadEta.bearingDeg({ lat: 26, lng: 87 }, { lat: 26, lng: 88 })), 90);
  assert.equal(Math.round(roadEta.bearingDeg({ lat: 26, lng: 87 }, { lat: 25, lng: 87 })), 180);
});
