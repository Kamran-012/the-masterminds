"use strict";
// End to end, offline: what a caller says -> place AI -> the names POST /api/voice/bookings resolves -> a fare.
// For every confident trip in the demo test set, the bookingName values must resolve through the same
// place index the booking endpoint builds (server.js placeIndex) to the same coordinates, and get a quote.
const test = require("node:test");
const assert = require("node:assert/strict");
const placeAi = require("../lib/place-ai");
const places = require("../lib/places");
const pricing = require("../public/ride-pricing");
const score = require("../public/place-ai-score.js");
const { cases } = require("../public/place-ai-cases.json");

test("confident trips from the place AI can be booked by name", () => {
  const rows = placeAi.placeIndexRows();
  // Same order as server.js placeIndex(): verified places first (place_aliases rows would sit in between).
  const index = places.createPlaceIndex(rows.filter(r => r.verified).concat(rows.filter(r => !r.verified)));
  let checked = 0;
  for (const tc of cases) {
    const r = placeAi.understand({ text: tc.text }, { limit: 5, llm: false });
    if (r.mode !== "trip" || !r.pickup || !r.destination || score.isHandoff(r.pickup) || score.isHandoff(r.destination)) continue;
    if (r.pickup.name === r.destination.name) continue;
    checked++;
    const trip = places.resolveTrip(r.pickup.bookingName, r.destination.bookingName, index);
    assert.deepEqual(trip.problems, [], `${tc.id}: ${r.pickup.bookingName} -> ${r.destination.bookingName}`);
    assert.ok(Math.abs(trip.pickup.place.lat - r.pickup.lat) < 1e-4 && Math.abs(trip.pickup.place.lng - r.pickup.lng) < 1e-4, `${tc.id}: pickup moved`);
    assert.ok(Math.abs(trip.destination.place.lat - r.destination.lat) < 1e-4, `${tc.id}: destination moved`);
    for (const vehicle of ["Bike", "Car", "Auto / E-rickshaw"]) assert.ok(pricing.quote(vehicle, trip.pickup.place, trip.destination.place), `${tc.id}: no ${vehicle} quote`);
  }
  assert.ok(checked >= 40, `only ${checked} confident trips checked`);
});
