const test = require("node:test");
const assert = require("node:assert/strict");
const placeAi = require("../lib/place-ai");
const places = require("../lib/places");
const { toLatin, toDevanagari } = require("../lib/devanagari");

const KM = (a, b) => places.distanceKm(a, b);
const single = text => placeAi.understand({ text }).place;

test("Devanagari is romanized with Nepali schwa deletion", () => {
  assert.equal(toLatin("विराटनगर"), "biratnagar");
  assert.equal(toLatin("रानी मन्दिर पछाडि"), "rani mandir pachhadi");
  assert.equal(toLatin("कञ्चनबारी"), "kanchanbari");
  assert.equal(toLatin("वडा नं ५"), "bada nan 5");
  assert.match(toDevanagari("Traffic Chowk"), /ट्राफिक चोक/);
});

test("phonetic keys fold spelling, ASR and Maithili variants together", () => {
  const same = (a, b) => assert.equal(placeAi.phoneticKey(a), placeAi.phoneticKey(b), `${a} ~ ${b}`);
  same("chowk", "chok");
  same("chauk", "chok");
  same("koshi", "kosi");
  same("traffic", "traphik");
  same("bhatbhateni", "batbateni");
  same("lakshmi", "lachhmi");
  same("jatuwa", "jatuva");
  same("mandira", "mandir");
  assert.ok(placeAi.keySimilarity(placeAi.phoneticKey("keshaliya"), placeAi.phoneticKey("kesliya")) >= 0.8);
  assert.equal(placeAi.keySimilarity("rani", "ram"), 0);
});

test("'Rani Mandir pachhadi' resolves to Rani Mandir with a behind relation", () => {
  for (const text of ["Rani Mandir pachhadi", "रानी मन्दिर पछाडि", "rani ko mandir ko pachadi", "Rani mandir ke peeche"]) {
    const place = single(text);
    assert.equal(place.status, "matched", text);
    assert.equal(place.name, "Rani Mandir", text);
    assert.equal(place.relation.type, "behind", text);
    assert.ok(place.confidence >= 0.8, `${text}: ${place.confidence}`);
    assert.ok(place.radiusM >= 150, "a relative description widens the search radius");
    assert.ok(place.candidates.length >= 1 && place.candidates[0].name === "Rani Mandir");
  }
});

test("mixed-script trips are split into pickup and destination", () => {
  const cases = [
    ["ट्राफिक चोकबाट कोशी अस्पताल", "Traffic Chowk", "Koshi Hospital"],
    ["Traffic chowk bata Koshi hospital samma", "Traffic Chowk", "Koshi Hospital"],
    ["from nobel hospital to bus park please", "Nobel Medical College", "Biratnagar Bus Park"],
    ["Hamra Bargachhi s Nobel jaib", "Bargachhi Chowk", "Nobel Medical College"],
    ["bhatbhateni ke samne se hawai adda", "Bhatbhateni Supermarket", "Biratnagar Airport"],
    ["jatuwa chowk dekhi tinpaini samma jana chha", "Jatuwa", "Tinpaini"],
    ["mahendra morang campus बाट रंगशाला सम्म", "Mahendra Morang Campus", "Sahid Rangashala"]
  ];
  for (const [text, pickup, destination] of cases) {
    const r = placeAi.understand({ text });
    assert.equal(r.mode, "trip", text);
    assert.equal(r.pickup?.name, pickup, `${text} pickup`);
    assert.equal(r.destination?.name, destination, `${text} destination`);
    assert.ok(r.pickup.confidence >= 0.6 && r.destination.confidence >= 0.6, text);
  }
  const relative = placeAi.understand({ text: "bhatbhateni ke samne se airport jaib" });
  assert.equal(relative.pickup.relation.type, "front");
});

test("misspellings and ASR-style errors still resolve", () => {
  for (const [text, name] of [
    ["trafik chok", "Traffic Chowk"],
    ["kosi aspatal ko gate", "Koshi Hospital"],
    ["kanchanbadi", "Kanchanbari"],
    ["noble hospital najik", "Nobel Medical College"],
    ["bargachi chowk", "Bargachhi Chowk"],
    ["jute mil ko pachhadi", "Biratnagar Jute Mills"],
    ["नोबेल अस्पताल नजिक", "Nobel Medical College"]
  ]) {
    const place = single(text);
    assert.equal(place.name, name, text);
    assert.ok(place.confidence >= 0.6, `${text}: ${place.confidence}`);
  }
});

test("a place named next to a reference place uses the reference to rank", () => {
  const r = single("Traffic Chowk najik ko Kali Mandir");
  assert.equal(r.name, "Kali Mandir");
  assert.equal(r.relation.type, "near");
  assert.equal(r.anchor.name, "Traffic Chowk");
});

test("unknown or vague descriptions are not guessed", () => {
  for (const text of ["Ramesh ko pasal", "mandir pachhadi", "hello dai", "xyzzy qwerty"]) {
    const place = single(text);
    assert.notEqual(place.status, "matched", text);
    assert.ok(place.confidence < 0.5, `${text}: ${place.confidence}`);
  }
});

test("ward numbers are understood in several spellings", () => {
  for (const text of ["ward 5", "wada no 5", "वडा नं ५", "panch number ward", "Biratnagar-5"]) {
    const r = placeAi.understand({ text });
    assert.equal(r.place.wardAsked, 5, text);
  }
});

test("separate pickup and destination fields are resolved independently", () => {
  const r = placeAi.understand({ pickup: "rani mandir", destination: "एयरपोर्ट" });
  assert.equal(r.mode, "trip");
  assert.equal(r.pickup.name, "Rani Mandir");
  assert.equal(r.destination.name, "Biratnagar Airport");
  assert.ok(KM(r.pickup, r.destination) > 5);
});

test("responses carry attribution, timing and a booking name Daksha's endpoint accepts", () => {
  const r = placeAi.understand({ text: "Traffic chowk bata Koshi hospital" });
  assert.match(r.attribution, /OpenStreetMap contributors/);
  assert.ok(r.tookMs < 200);
  const index = places.createPlaceIndex(placeAi.placeIndexRows());
  const trip = places.resolveTrip(r.pickup.bookingName, r.destination.bookingName, index);
  assert.deepEqual(trip.problems, []);
  assert.equal(trip.pickup.place.name, r.pickup.bookingName);
});

test("knowledge-base names only match exactly in the booking index", () => {
  const index = places.createPlaceIndex([
    { alias: "traffic chowk", place_name: "Traffic Chowk", lat: 26.4547, lng: 87.2748 },
    { alias: "Shree Shiva Temple near Jatuwa", place_name: "Shree Shiva Temple near Jatuwa", lat: 26.47, lng: 87.29, exactOnly: true }
  ]);
  assert.equal(places.resolve("Shree Shiva Temple near Jatuwa", index).place.name, "Shree Shiva Temple near Jatuwa");
  assert.equal(places.resolve("some temple", index), null);
  assert.equal(places.suggest("shree", index).length, 0);
  assert.equal(places.resolve("traffic chowk", index).place.name, "Traffic Chowk");
});

test("every resolution stays fast", () => {
  const phrases = ["Rani Mandir pachhadi", "ट्राफिक चोकबाट कोशी अस्पताल", "Hamra Bargachhi s Nobel jaib", "Ramesh ko pasal najik"];
  placeAi.understand({ text: phrases[0] });
  const started = process.hrtime.bigint();
  for (let i = 0; i < 50; i++) for (const text of phrases) placeAi.understand({ text });
  const perCallMs = Number(process.hrtime.bigint() - started) / 1e6 / 200;
  assert.ok(perCallMs < 25, `average ${perCallMs.toFixed(2)} ms`);
});
