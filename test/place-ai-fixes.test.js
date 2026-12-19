"use strict";
// Regressions found with the demo test set (public/place-ai-cases.json on branch place-ai-demo).
const test = require("node:test");
const assert = require("node:assert/strict");
const { understand } = require("../lib/place-ai");

const trip = text => understand({ text }, { limit: 5 });
const name = r => (r && r.status !== "not_found" ? r.name : null);

test("a relation word glued to a postposition still splits the trip", () => {
  const r = trip("रानी मन्दिर पछाडिबाट बसपार्क सम्म");
  assert.equal(r.mode, "trip");
  assert.equal(name(r.pickup), "Rani Mandir");
  assert.equal(r.pickup.relation.type, "behind");
  assert.match(name(r.destination), /Bus ?Park/i);
  assert.equal(name(trip("काली मन्दिर अगाडिबाट रंगशाला सम्म").pickup), "Kali Mandir");
});

test("'... ma chhu' before a destination marks the pickup", () => {
  const r = trip("hajur ma Hatkhola ma chhu, Nobel hospital jana paryo");
  assert.match(name(r.pickup), /Hatkhola/);
  assert.equal(name(r.destination), "Nobel Medical College");
  assert.equal(name(trip("Bargachhi chowk ma xu, airport jane").destination), "Biratnagar Airport");
  // Alone it stays one place with a pickup hint.
  const single = trip("Pushpalal chowk ma chhu");
  assert.equal(single.mode, "single");
  assert.equal(single.fieldHint, "pickup");
});

test("'gate to' splits the trip, 'next to' does not", () => {
  const r = trip("Hi, I need a bike from Mahendra Morang campus gate to the airport at 5");
  assert.equal(name(r.pickup), "Mahendra Morang Campus");
  assert.equal(r.pickup.relation.type, "gate");
  assert.equal(name(r.destination), "Biratnagar Airport");
  const near = trip("next to Traffic Chowk");
  assert.equal(near.mode, "single");
  assert.equal(near.place.relation.type, "near");
});

test("places outside Biratnagar hand over instead of matching a look-alike", () => {
  for (const text of ["Thamel, Kathmandu", "पोखरा लेकसाइड", "Kathmandu airport"]) {
    const r = trip(text);
    assert.equal((r.place || r.destination || r.pickup).status, "not_found", text);
  }
  assert.equal(trip("Kathmandu jane bus park").destination.status, "not_found");
  assert.equal(name(trip("Bank of Kathmandu").place), "Bank of Kathmandu Limited");
});

test("a name made only of type words still matches, and filler-only ends are dropped", () => {
  assert.equal(name(trip("Mal Pokhari").place), "Mal Pokhari");
  const r = trip("send a car to Mal Pokhari");
  assert.equal(r.pickup, null);
  assert.equal(name(r.destination), "Mal Pokhari");
  assert.equal(trip("mandir pachhadi").place.status, "not_found");
});
