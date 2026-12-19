const test = require("node:test");
const assert = require("node:assert/strict");
const build = require("../scripts/build-biratnagar-places");
const fixture = require("./fixtures/overpass-biratnagar-sample.json");

const data = build.transform(fixture.places, fixture.boundaries, { generatedAt: "fixed" });
const byName = name => data.places.filter(p => p.name === name);

test("keeps every named feature in the box with coordinates and credits OpenStreetMap", () => {
  assert.match(data.attribution, /OpenStreetMap contributors/);
  assert.match(data.attribution, /ODbL/);
  assert.equal(data.osmTimestamp, "2026-12-01T00:00:00Z");
  assert.equal(byName("Outside the box").length, 0);
  assert.equal(data.places.some(p => p.name === "Jogbani Route"), false, "bus routes are not places");
  assert.equal(data.places.some(p => p.name === "Biratnagar" && p.cat === "city"), false, "boundary relations are handled as wards/city");
  for (const place of data.places) {
    assert.ok(Number.isFinite(place.lat) && Number.isFinite(place.lng), place.name);
    assert.match(place.id, /^[nwr]\d+$/);
  }
});

test("names: Devanagari, romanized and alternate names", () => {
  const chowk = byName("Traffic Chowk")[0];
  assert.equal(chowk.ne, "ट्राफिक चोक");
  assert.equal(chowk.cat, "chowk");
  const hospital = byName("Koshi Hospital")[0];
  assert.deepEqual(hospital.alt, ["Koshi Zonal Hospital", "Koshi Anchal Hospital"]);
  const school = byName("Shree Janata Secondary School")[0];
  assert.ok(school.neAuto, "places without name:ne get a generated Devanagari spelling");
  assert.equal(school.ne, undefined);
});

test("a temple mapped as a node and as an outline becomes one place", () => {
  const temples = data.places.filter(p => /rani mandir/i.test(p.name) || p.ne === "रानी मन्दिर");
  assert.equal(temples.length, 1);
  assert.equal(temples[0].cat, "temple");
  assert.equal(temples[0].ne, "रानी मन्दिर");
});

test("road segments with one name merge, distant namesakes stay separate", () => {
  const roads = byName("Main Road");
  assert.equal(roads.length, 2);
  const city = roads.find(r => r.lat < 26.5);
  assert.equal(city.pts.length, 2);
});

test("wards and municipality come from the boundaries", () => {
  assert.equal(data.city.name, "Biratnagar");
  assert.deepEqual(data.wards.map(w => w.ward), [3, 8]);
  assert.equal(byName("Rani Mandir")[0]?.ward ?? data.places.find(p => p.ne === "रानी मन्दिर").ward, 3);
  assert.equal(byName("Koshi Hospital")[0].ward, 8);
  assert.equal(byName("Koshi Hospital")[0].area, "Biratnagar");
  assert.equal(build.wardNumberOf({ name: "Ward No. 12" }), 12);
  assert.equal(build.wardNumberOf({ name: "वडा नं. ५" }), 5);
});

test("serialized output is valid JSON with one place per line", () => {
  const text = build.serialize(data);
  assert.deepEqual(JSON.parse(text).places, data.places);
  assert.equal(text.split("\n").filter(line => line.startsWith('    {"id"')).length, data.places.length);
});

test("the resolver can be built from the generated file", () => {
  const placeAi = require("../lib/place-ai");
  const ix = placeAi.buildIndex(data);
  const rani = ix.places.find(p => p.name === "Rani Mandir");
  assert.equal(rani.source, "osm+curated", "curated landmark attaches to the OpenStreetMap feature");
  assert.equal(rani.lat, data.places.find(p => p.ne === "रानी मन्दिर").lat, "OpenStreetMap coordinate replaces the estimate");
});
