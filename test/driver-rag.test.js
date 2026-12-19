const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const rag = require("../lib/driver-rag");

const Z = rag.ZONES;
// 2026-12-21 is a Monday. 02:30 UTC is 08:15 Nepal time; 12:15 UTC is 18:00.
const MONDAY_MORNING = new Date("2026-12-21T02:30:00Z");
const MONDAY_EVENING = new Date("2026-12-21T12:15:00Z");
const OFF = { GORIDE_HOTSPOT_DEMO: "off" };

/** n rides from one area at a Nepal hour on each of the last `days` weekdays. */
function history(fromId, toId, nptHour, { perDay = 3, days = 10, vehicle = "Auto / E-rickshaw" } = {}) {
  const rows = [];
  for (let back = 1; rows.length < perDay * days && back < 40; back += 1) {
    const at = new Date(Date.UTC(2026, 11, 21 - back, nptHour, 10) - 345 * 60000);
    if (rag.nepalTime(at).dayType !== "weekday") continue;
    for (let i = 0; i < perDay; i += 1) {
      rows.push({
        id: `${fromId}-${back}-${i}`, pickup: Z[fromId].name, destination: Z[toId].name,
        pickup_lat: Z[fromId].lat, pickup_lng: Z[fromId].lng, destination_lat: Z[toId].lat, destination_lng: Z[toId].lng,
        vehicle, status: "completed", created_at: new Date(at.getTime() + i * 60000)
      });
    }
  }
  return rows;
}

function waiting(id, from, to, { minutesAgo = 2, vehicle = "Auto / E-rickshaw", status = "searching" } = {}) {
  return {
    id, pickup: "pin", destination: "pin", vehicle, status,
    pickup_lat: from.lat, pickup_lng: from.lng, destination_lat: to.lat, destination_lng: to.lng,
    created_at: new Date(MONDAY_MORNING.getTime() - minutesAgo * 60000)
  };
}

test("Nepal time is UTC+05:45 and Saturday is the holiday", () => {
  assert.deepEqual(
    { hour: rag.nepalTime(MONDAY_MORNING).hour, dayType: rag.nepalTime(MONDAY_MORNING).dayType },
    { hour: 8.25, dayType: "weekday" }
  );
  assert.equal(rag.nepalTime("2026-12-19T06:00:00Z").dayType, "saturday");
  assert.equal(rag.nepalTime("2026-12-19T18:30:00Z").dayType, "weekday"); // already Sunday 00:15 in Nepal
});

test("rides are placed in areas by pin, or by name when there is no pin", () => {
  assert.equal(rag.assignZone(26.4612, 87.2652), "bus-park");
  assert.equal(rag.assignZone(null, null, "Koshi aspatal gate"), "koshi-hospital");
  assert.equal(rag.assignZone(27.7, 85.3, ""), null); // Kathmandu is not a Biratnagar area
});

test("retrieval returns the profiles that match the time of day", () => {
  const index = rag.buildIndex(history("bus-park", "traffic-chowk", 7).concat(history("bhatbhateni", "tinpaini", 18)), { now: MONDAY_MORNING });
  const morning = rag.retrieve(index, rag.nepalTime(MONDAY_MORNING)).filter(r => r.doc.kind === "history");
  assert.equal(morning[0].doc.zone, "bus-park");
  assert.ok(!morning.some(r => r.doc.zone === "bhatbhateni"), "evening shopping profile should not match 8 AM");
});

test("hotspots follow the hour, waiting riders and nearby competition", () => {
  const rides = history("bus-park", "traffic-chowk", 8).concat(history("bhatbhateni", "tinpaini", 18));
  const index = rag.buildIndex(rides, { now: MONDAY_EVENING });
  const driver = { lat: Z["traffic-chowk"].lat, lng: Z["traffic-chowk"].lng, vehicle: "Auto / E-rickshaw" };

  const morning = rag.rankHotspots(index, { query: rag.nepalTime(MONDAY_MORNING), driver });
  assert.equal(morning[0].zone.id, "bus-park");
  assert.ok(morning[0].expectedRidesNextHour >= 1, JSON.stringify(morning[0])); // 3 rides at 08:10 spread over a 2-hour slot
  const evening = rag.rankHotspots(index, { query: rag.nepalTime(MONDAY_EVENING), driver });
  assert.equal(evening[0].zone.id, "bhatbhateni");

  // Five other drivers parked at Bus Park push it below an equal area with none.
  const crowded = Array.from({ length: 5 }, () => ({ lat: Z["bus-park"].lat, lng: Z["bus-park"].lng }));
  const both = rag.buildIndex(history("bus-park", "traffic-chowk", 8).concat(history("koshi-hospital", "hatkhola", 8)), { now: MONDAY_MORNING });
  const ranked = rag.rankHotspots(both, { query: rag.nepalTime(MONDAY_MORNING), driver, drivers: crowded });
  const order = ranked.map(h => h.zone.id);
  assert.ok(order.indexOf("koshi-hospital") !== -1 && order.indexOf("koshi-hospital") < order.indexOf("bus-park") || !order.includes("bus-park"), order.join(","));
  const all = rag.rankHotspots(both, { query: rag.nepalTime(MONDAY_MORNING), driver, drivers: crowded, limit: 20 });
  assert.equal(all.find(h => h.zone.id === "bus-park").nearbyDrivers, 5);
});

test("pooling groups riders going the same way and skips bad matches", () => {
  const busPark = Z["bus-park"];
  const near = { lat: busPark.lat + 0.001, lng: busPark.lng + 0.001 };
  const jatuwa = Z.jatuwa;
  const bargachhi = Z.bargachhi;
  const rani = Z.rani;
  const open = [
    waiting("a", busPark, jatuwa),
    waiting("b", near, bargachhi),        // same direction, drop on the way
    waiting("c", busPark, rani),          // opposite direction
    waiting("d", busPark, jatuwa, { vehicle: "Bike" }),
    waiting("e", busPark, jatuwa, { minutesAgo: 45 })
  ];
  const pools = rag.findPools(open, { now: MONDAY_MORNING });
  assert.equal(pools.length, 1);
  assert.deepEqual(pools[0].rideIds.sort(), ["a", "b"]);
  assert.ok(pools[0].savedKm > 1, JSON.stringify(pools[0]));
  assert.ok(pools[0].maxDetourPct <= 40);
  assert.equal(pools[0].pickupArea, "Biratnagar Bus Park");
});

function geminiReply(json, { ok = true, status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return { ok, status, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }] }) };
  };
  return { calls, fetchImpl };
}

const INPUT = () => ({
  rides: history("bus-park", "traffic-chowk", 8).concat(history("koshi-hospital", "hatkhola", 8, { perDay: 2 })),
  open: [waiting("r-1", Z["bus-park"], Z.jatuwa), waiting("r-2", Z["bus-park"], Z.bargachhi)],
  driver: { lat: 26.4547, lng: 87.2748, vehicle: "Car" },
  now: MONDAY_MORNING
});

test("Gemini orders only the retrieved candidate areas and sees no personal data", async () => {
  rag.clearCache();
  const { calls, fetchImpl } = geminiReply({
    summary: "Koshi Hospital and Bus Park are busy now.",
    hotspots: [{ zone_id: "koshi-hospital", reason: "Morning outpatients, few drivers." }, { zone_id: "bus-park", reason: "Riders waiting." }],
    pooling_tip: "Take the two Bus Park riders together."
  });
  const out = await rag.suggest(INPUT(), { env: { ...OFF, GEMINI_API_KEY: "test-key" }, fetchImpl });
  assert.equal(out.analysis.by, "gemini");
  assert.deepEqual(out.hotspots.map(h => h.zone.id), ["koshi-hospital", "bus-park"]);
  assert.equal(out.hotspots[0].aiReason, "Morning outpatients, few drivers.");
  assert.equal(out.pooling.tip, "Take the two Bus Park riders together.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["x-goog-api-key"], "test-key");
  const prompt = calls[0].body.contents[0].parts[0].text;
  assert.match(prompt, /Biratnagar Bus Park/);
  for (const secret of ["r-1", "r-2", "26.4547", "87.2748", "test-key"]) assert.ok(!prompt.includes(secret), `prompt leaked ${secret}`);
  assert.ok(!out.pooling.live.some(p => "rideIds" in p), "drivers never get ride ids");

  // The same question within five minutes is served from the cache.
  const again = await rag.suggest(INPUT(), { env: { ...OFF, GEMINI_API_KEY: "test-key" }, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(again.analysis.cached, true);
});

test("an answer outside the candidates, an error or no key falls back to the rules", async () => {
  rag.clearCache();
  const invented = geminiReply({ summary: "Go to Kathmandu.", hotspots: [{ zone_id: "kathmandu", reason: "x" }] });
  const bad = await rag.suggest(INPUT(), { env: { ...OFF, GEMINI_API_KEY: "k" }, fetchImpl: invented.fetchImpl });
  assert.equal(bad.analysis.by, "rules");
  assert.equal(bad.analysis.fallbackReason, "bad_answer");
  assert.ok(bad.hotspots.length > 0 && bad.analysis.summary.startsWith("Head toward"));

  rag.clearCache();
  const busy = geminiReply({}, { ok: false, status: 429 });
  assert.equal((await rag.suggest(INPUT(), { env: { ...OFF, GEMINI_API_KEY: "k" }, fetchImpl: busy.fetchImpl })).analysis.fallbackReason, "busy");

  const throws = async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); };
  assert.equal((await rag.suggest(INPUT(), { env: { ...OFF, GEMINI_API_KEY: "k" }, fetchImpl: throws })).analysis.fallbackReason, "timeout");

  const none = await rag.suggest(INPUT(), { env: OFF });
  assert.equal(none.analysis.fallbackReason, "no_key");
  assert.equal(none.pooling.live.length, 1);
  assert.match(none.pooling.tip, /same way/);
});

test("bikes get no pooling and admins can see ride ids", async () => {
  const bike = await rag.suggest({ ...INPUT(), driver: { vehicle: "Bike" } }, { env: OFF });
  assert.equal(bike.pooling.available, false);
  assert.deepEqual(bike.pooling.live, []);
  const admin = await rag.suggest({ ...INPUT(), includeRideIds: true }, { env: OFF });
  assert.deepEqual(admin.pooling.live[0].rideIds.sort(), ["r-1", "r-2"]);
});

test("thin history is topped up with labelled sample trips, never silently", async () => {
  assert.equal(rag.demoMode({}, 3), true);
  assert.equal(rag.demoMode({}, rag.MIN_REAL_RIDES), false);
  assert.equal(rag.demoMode({ GORIDE_HOTSPOT_DEMO: "off" }, 0), false);
  const out = await rag.suggest({ rides: [], now: MONDAY_MORNING, driver: { lat: 26.4547, lng: 87.2748, vehicle: "Auto / E-rickshaw" } }, { env: {} });
  assert.equal(out.data.demo, true);
  assert.equal(out.data.realRides, 0);
  assert.match(out.data.note, /not real requests/);
  assert.equal(out.hotspots.length, 3);
  assert.ok(out.pooling.live.every(p => p.demo === true));
  const off = await rag.suggest({ rides: [], now: MONDAY_MORNING }, { env: OFF });
  assert.equal(off.data.demo, false);
  assert.equal(off.pooling.live.length, 0);
});

test("the hotspot routes are driver-only and admin-only", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const driverRoute = source.slice(source.indexOf('route("GET", "/api/driver/hotspots"'));
  assert.match(driverRoute.slice(0, 300), /user\.role !== "driver"\) throw new HttpError\(403/);
  assert.ok(source.includes('route("GET", "/api/admin/hotspots"'), "admin route lives under /api/admin/ so the admin check applies");
});
