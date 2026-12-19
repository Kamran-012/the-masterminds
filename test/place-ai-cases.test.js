"use strict";
// Checks the place AI test set and its scorer (public/place-ai-cases.json, public/place-ai-score.js).
// It does not assert an accuracy level: run scripts/place-ai-eval.js for that.
const test = require("node:test");
const assert = require("node:assert/strict");
const { cases } = require("../public/place-ai-cases.json");
const score = require("../public/place-ai-score.js");

test("test set has at least 40 well-formed cases with unique ids", () => {
  assert.ok(cases.length >= 40);
  const ids = new Set();
  for (const tc of cases) {
    assert.ok(tc.id && !ids.has(tc.id), `duplicate or missing id ${tc.id}`);
    ids.add(tc.id);
    assert.ok(typeof tc.text === "string" && tc.text.length > 0 && tc.text.length <= 300);
    assert.ok(score.LANG_NAMES[tc.lang], `unknown lang ${tc.lang}`);
    const keys = Object.keys(tc.expect);
    assert.ok(keys.length && keys.every(k => ["place", "pickup", "destination"].includes(k)));
    for (const v of Object.values(tc.expect)) assert.ok(v === null || v === "handoff" || (Array.isArray(v) && v.length));
  }
});

test("scorer grades trips, single places, relations and hand-overs", () => {
  const res = (name, confidence, extra) => ({ name, bookingName: name, status: "matched", confidence, candidates: [{ name, score: confidence }], ...extra });
  const trip = { mode: "trip", pickup: res("Rani Mandir", 0.9, { relation: { type: "behind", word: "pachhadi" } }), destination: res("Traffic Chowk", 1) };
  assert.equal(score.gradeCase({ expect: { pickup: ["Rani Mandir"], destination: ["Traffic Chowk"] }, relation: { pickup: "behind" } }, trip).ok, true);
  assert.equal(score.gradeCase({ expect: { pickup: ["Rani Mandir"], destination: ["Traffic Chowk"] }, relation: { pickup: "front" } }, trip).ok, false);
  assert.equal(score.gradeCase({ expect: { pickup: ["Rani"], destination: ["Traffic Chowk"] } }, trip).ok, false, "Rani Mandir is not Rani");
  const weak = { mode: "single", place: res("Bank of Kathmandu", 0.4, { status: "ambiguous" }) };
  assert.equal(score.gradeCase({ expect: { place: "handoff" } }, weak).ok, true);
  assert.equal(score.gradeCase({ expect: { place: "handoff" } }, { mode: "single", place: res("Pork House", 0.6) }).ok, false);
  const destOnly = { mode: "trip", pickup: null, destination: res("Biratnagar Airport", 1) };
  assert.equal(score.gradeCase({ expect: { pickup: null, destination: ["Biratnagar Airport"] } }, destOnly).ok, true);
  const top3 = { mode: "single", place: { ...res("Shiva Mandir", 0.7), candidates: [{ name: "Shiva Mandir" }, { name: "Kali Mandir" }] } };
  const g = score.gradeCase({ expect: { place: ["Kali Mandir"] } }, top3);
  assert.equal(g.ok, false); assert.equal(g.top3, true);
});
