const test = require("node:test");
const assert = require("node:assert/strict");

const places = require("../lib/places");
const eta = require("../lib/eta");
const matching = require("../lib/matching");
const demand = require("../lib/demand");
const safety = require("../lib/safety");
const fraud = require("../lib/fraud");
const earnings = require("../lib/earnings");
const documents = require("../lib/document-checker");
const assistant = require("../lib/booking-assistant");
const support = require("../lib/support-rag");
const localLlm = require("../lib/local-llm");

const INDEX = places.createPlaceIndex([
  { alias: "biratnagar", place_name: "Biratnagar", area: "Biratnagar", lat: 26.4525, lng: 87.2718, kind: "area" },
  { alias: "brt", place_name: "Biratnagar", area: "Biratnagar", lat: 26.4525, lng: 87.2718, kind: "area" },
  { alias: "airport", place_name: "Biratnagar Airport", area: "Biratnagar", lat: 26.4815, lng: 87.2639, kind: "airport" },
  { alias: "itahari", place_name: "Itahari", area: "Itahari", lat: 26.6646, lng: 87.2744, kind: "area" }
]);

/* 2. Pickup-point assistant */
test("pickup assistant resolves aliases and computes trip distance", () => {
  const trip = places.resolveTrip("airport", "itahari", INDEX);
  assert.equal(trip.pickup.place.name, "Biratnagar Airport");
  assert.equal(trip.destination.place.name, "Itahari");
  assert.ok(trip.distanceKm > 15 && trip.distanceKm < 30, `unexpected distance ${trip.distanceKm}`);
  assert.deepEqual(trip.problems, []);
});

test("pickup assistant rejects unknown places and identical endpoints", () => {
  const unknown = places.resolveTrip("somewhere odd", "itahari", INDEX);
  assert.equal(unknown.pickup, null);
  assert.equal(unknown.problems[0].field, "pickup");
  const same = places.resolveTrip("brt", "Biratnagar", INDEX);
  assert.ok(same.problems.some(problem => problem.message.includes("same place")));
});

test("pickup assistant suggests and snaps to the nearest known stop", () => {
  const suggestions = places.suggest("birat", INDEX);
  assert.equal(suggestions[0].name, "Biratnagar");
  const near = places.nearest(26.4820, 87.2640, INDEX, 1);
  assert.equal(near[0].name, "Biratnagar Airport");
});

/* 4. ETA prediction */
test("ETA prediction scales with distance, vehicle and time of day", () => {
  const bike = eta.predict({ distanceKm: 10, vehicle: "Bike", hourOfDay: 13 });
  const car = eta.predict({ distanceKm: 10, vehicle: "Car", hourOfDay: 13 });
  const peak = eta.predict({ distanceKm: 10, vehicle: "Bike", hourOfDay: 18 });
  assert.ok(bike.minutes > 20 && bike.minutes < 35, `bike ${bike.minutes}`);
  assert.ok(car.minutes < bike.minutes);
  assert.ok(peak.minutes > bike.minutes);
  assert.equal(eta.predict({ distanceKm: 0, vehicle: "Bike" }).minutes, null);
});

test("ETA model fits speed from completed trips", () => {
  const samples = Array.from({ length: 8 }, (_, index) => ({
    vehicle: "Bike",
    distanceKm: 2 + index,
    durationMin: (2 + index) * 2.5
  }));
  const model = eta.fitModel(samples);
  assert.ok(model.speeds.bike > 20 && model.speeds.bike < 26, `speed ${model.speeds.bike}`);
  assert.equal(model.samples.bike, 8);
});

/* 3. Driver matching */
test("driver matching ranks close, rated, free drivers and skips unusable ones", () => {
  const ride = { vehicle: "Bike", pickupLat: 26.4525, pickupLng: 87.2718 };
  const ranked = matching.rankCandidates(ride, [
    { phone: "+1", name: "far", lat: 26.49, lng: 87.31, online: true, approved: true, rating: 4.8, activeRides: 0, vehicle: "Bike", lastSeenMin: 1 },
    { phone: "+2", name: "near", lat: 26.455, lng: 87.273, online: true, approved: true, rating: 4.5, activeRides: 0, vehicle: "Bike", lastSeenMin: 2 },
    { phone: "+3", name: "busy", lat: 26.453, lng: 87.272, online: true, approved: true, rating: 5, activeRides: 1, vehicle: "Bike", lastSeenMin: 1 },
    { phone: "+4", name: "offline", lat: 26.453, lng: 87.272, online: false, approved: true, rating: 5, activeRides: 0, vehicle: "Bike", lastSeenMin: 1 },
    { phone: "+5", name: "unapproved", lat: 26.453, lng: 87.272, online: true, approved: false, rating: 5, activeRides: 0, vehicle: "Bike", lastSeenMin: 1 }
  ]);
  assert.deepEqual(ranked.map(item => item.phone), ["+2", "+1"]);
  assert.ok(ranked[0].score > ranked[1].score);
});

test("driver matching honours the female-driver preference", () => {
  const ride = { vehicle: "Bike", pickupLat: 26.4525, pickupLng: 87.2718, requestedFemaleDriver: true };
  const ranked = matching.rankCandidates(ride, [
    { phone: "+1", lat: 26.453, lng: 87.272, online: true, approved: true, rating: 5, activeRides: 0, female: false },
    { phone: "+2", lat: 26.454, lng: 87.273, online: true, approved: true, rating: 4.6, activeRides: 0, female: true }
  ]);
  assert.deepEqual(ranked.map(item => item.phone), ["+2"]);
});

/* 5. Demand forecasting */
test("demand forecast finds the trend and projects the next hours", () => {
  const buckets = [1, 2, 3, 4, 5, 6].map((rides, index) => ({
    area: "biratnagar",
    hour: `2026-12-06T0${index}:00`,
    rides
  }));
  const result = demand.forecastDemand(buckets, { horizon: 2 });
  assert.equal(result.areas.length, 1);
  assert.equal(result.areas[0].direction, "rising");
  assert.equal(result.areas[0].forecast.length, 2);
  assert.ok(result.areas[0].forecast[1].expectedRides >= result.areas[0].forecast[0].expectedRides);
});

/* 6. Safety monitoring */
test("safety rules flag speeding, deviation and long stops", () => {
  const trip = {
    status: "in_progress",
    pickup: { lat: 26.4525, lng: 87.2718 },
    destination: { lat: 26.6646, lng: 87.2744 }
  };
  const pings = [
    { lat: 26.4525, lng: 87.2718, speedKmh: 30, at: "2026-12-06T10:00:00Z" },
    { lat: 26.4526, lng: 87.2719, speedKmh: 95, at: "2026-12-06T10:01:00Z" },
    { lat: 26.4527, lng: 87.2720, speedKmh: 20, at: "2026-12-06T10:20:00Z" }
  ];
  const events = safety.detectAnomalies(trip, pings, new Date("2026-12-06T10:20:30Z"));
  const kinds = events.map(event => event.kind);
  assert.ok(kinds.includes("overspeed"));
  assert.ok(kinds.includes("long_stop"));
});

test("safety rules flag a stale location feed and off-route movement", () => {
  const trip = {
    status: "in_progress",
    pickup: { lat: 26.4525, lng: 87.2718 },
    destination: { lat: 26.6646, lng: 87.2744 }
  };
  const pings = [{ lat: 26.9, lng: 88.2, speedKmh: 40, at: "2026-12-06T10:00:00Z" }];
  const events = safety.detectAnomalies(trip, pings, new Date("2026-12-06T10:30:00Z"));
  const kinds = events.map(event => event.kind);
  assert.ok(kinds.includes("location_stale"));
  assert.ok(kinds.includes("route_deviation"));
});

/* 7. Fraud detection */
test("fraud rules score cancellation bursts and high decline rates", () => {
  const clean = fraud.detectSignals({ cancels24h: 0, assignments: 10, declines: 1 });
  assert.equal(clean.level, "none");

  const risky = fraud.detectSignals({
    cancels24h: 5,
    rides24h: 6,
    assignments: 10,
    declines: 7,
    completedZeroFare: 3,
    fastCompletions: 2
  });
  assert.ok(risky.score >= 60);
  assert.equal(risky.level, "high");
  assert.equal(risky.reviewRequired, true);
  assert.ok(risky.signals.some(signal => signal.signal === "decline_rate"));
});

test("fraud summary derives counters from ride rows", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const summary = fraud.summarizeActivity({
    now,
    rents: [],
    rides: [
      { status: "cancelled", created_at: "2026-12-06T10:00:00Z" },
      { status: "completed", fare: 0, created_at: "2026-12-06T09:00:00Z", started_at: "2026-12-06T09:00:00Z", completed_at: "2026-12-06T09:01:00Z" }
    ],
    declines: 3,
    assignments: 4,
    ratings: [
      { passenger_phone: "+a" }, { passenger_phone: "+a" }, { passenger_phone: "+a" },
      { passenger_phone: "+a" }, { passenger_phone: "+a" }, { passenger_phone: "+a" },
      { passenger_phone: "+a" }, { passenger_phone: "+a" }, { passenger_phone: "+a" },
      { passenger_phone: "+a" }, { passenger_phone: "+a" }
    ]
  });
  assert.equal(summary.cancels24h, 1);
  assert.equal(summary.completedZeroFare, 1);
  assert.equal(summary.ratingsFromSamePassenger, 11);
  assert.equal(summary.fastCompletions, 1);
});

/* 8. Driver earnings coach */
test("earnings coach summarises days, best hours and projects the week", () => {
  const now = new Date("2026-12-06T20:00:00Z");
  const rides = [
    { driver_earning: 90, completed_at: "2026-12-05T09:15:00Z" },
    { driver_earning: 110, completed_at: "2026-12-05T09:45:00Z" },
    { driver_earning: 70, completed_at: "2026-12-06T18:10:00Z" }
  ];
  const report = earnings.coachEarnings(rides, { now, days: 7 });
  assert.equal(report.trips, 3);
  assert.equal(report.totalEarning, 270);
  assert.ok(report.bestHours.length >= 1);
  assert.ok(report.projectionNextWeek > 0);
  assert.ok(Array.isArray(report.suggestions) && report.suggestions.length > 0);
});

/* 9. Document checker */
test("document checker accepts a valid application", () => {
  const result = documents.checkApplication({
    name: "Sita Rai",
    phone: "+9779812345678",
    license: "01-02-03456789",
    vehicle: "Bike",
    vehicleNumber: "BA 1 PA 1234",
    vehicleModel: "Honda Shine",
    vehicleColor: "Black",
    subscriptionPlan: "bike_weekly",
    qrImage: "data:image/png;base64,iVBORw0KGgo="
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.warnings.length, 0);
});

test("document checker explains each invalid field", () => {
  const result = documents.checkApplication({
    name: "S",
    phone: "12",
    license: "abc",
    vehicle: "Truck",
    vehicleNumber: "1234",
    vehicleModel: "",
    vehicleColor: "",
    subscriptionPlan: "gold_plan",
    qrImage: "not-an-image"
  });
  assert.equal(result.ok, false);
  const fields = result.errors.map(error => error.field).sort();
  assert.deepEqual(fields, ["license", "name", "phone", "qrImage", "subscriptionPlan", "vehicle", "vehicleColor", "vehicleModel", "vehicleNumber"]);
});

test("document checker warns when OCR cannot find the licence number", () => {
  const result = documents.checkApplication(
    {
      name: "Sita Rai",
      phone: "+9779812345678",
      license: "01-02-03456789",
      vehicle: "Bike",
      vehicleNumber: "BA 1 PA 1234",
      vehicleModel: "Honda Shine",
      vehicleColor: "Black",
      subscriptionPlan: "bike_weekly",
      qrImage: ""
    },
    { ocr: { text: "DRIVING LICENCE 01-02-99999999", confidence: 0.8 } }
  );
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some(warning => warning.field === "license"));
  assert.equal(result.ocr.used, true);
});

/* 1. Booking assistant */
test("booking assistant builds a draft from one sentence", () => {
  const parsed = assistant.parseBooking("book a car from the airport to itahari, pay by cash", INDEX);
  assert.equal(parsed.intent, "book");
  assert.equal(parsed.draft.vehicle, "Car");
  assert.equal(parsed.draft.payment, "Cash");
  assert.equal(parsed.draft.pickup.name, "Biratnagar Airport");
  assert.equal(parsed.draft.destination.name, "Itahari");
  assert.deepEqual(parsed.missing, []);
  assert.match(parsed.reply, /from Biratnagar Airport to Itahari/);
});

test("booking assistant asks for what is missing instead of guessing", () => {
  const parsed = assistant.parseBooking("I need a bike ride tomorrow", INDEX);
  assert.equal(parsed.intent, "book");
  assert.ok(parsed.missing.includes("pickup"));
  assert.ok(parsed.missing.includes("destination"));
  assert.match(parsed.reply, /tell me the pickup and destination/);
});

test("booking assistant detects non-booking intents", () => {
  assert.equal(assistant.parseBooking("how much is the fare to itahari", INDEX).intent, "fare");
  assert.equal(assistant.parseBooking("cancel my ride please", INDEX).intent, "cancel");
  assert.equal(assistant.parseBooking("where is my ride", INDEX).intent, "status");
});

/* 10. Support assistant (RAG) */
test("support assistant answers from the local corpus and respects roles", () => {
  const safety = support.answer("Is someone watching the driver on a trip?", "passenger");
  assert.ok(safety.sources.includes("Safety during a trip"));
  const earnings = support.answer("how are my earnings trending", "driver");
  assert.ok(earnings.sources.includes("Driver earnings coach"));
  assert.equal(support.answer("how are my earnings trending", "passenger").sources.includes("Driver earnings coach"), false);
});

test("support assistant has a safe fallback", () => {
  const result = support.answer("predict tomorrow's lottery numbers", "passenger");
  assert.match(result.text, /could not find that in GoRide help/i);
  assert.deepEqual(result.sources, []);
});

/* Small-model integration must stay local and optional */
test("small model client stays disabled unless a loopback endpoint is configured", () => {
  assert.equal(localLlm.localModelConfig({}).enabled, false);
  assert.equal(localLlm.localModelConfig({ GORIDE_LOCAL_LLM_URL: "https://api.example.com" }).enabled, false);
  assert.equal(localLlm.localModelConfig({ GORIDE_LOCAL_LLM_URL: "http://127.0.0.1:8080" }).enabled, true);
});
