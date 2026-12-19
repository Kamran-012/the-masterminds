"use strict";
// lib/gemini-models.js: current model IDs by default (2.5 answers 404 for new API keys), overridable by env.
const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("../lib/gemini-models");

test("defaults are current models, not the 2.5 family that new keys can't use", () => {
  assert.equal(m.placeModel({}), "gemini-3.6-flash");
  assert.equal(m.sttModel({}), "gemini-3.6-flash");
  assert.equal(m.textModel({}), "gemini-3.6-flash");
  assert.equal(m.voiceParserModel({}), "gemini-3.5-flash-lite");
  assert.equal(m.liveModel({}), "gemini-3.8-live");
  for (const id of Object.values(m.DEFAULTS)) assert.doesNotMatch(id, /gemini-2\.5/);
});

test("env vars choose the model: specific first, then GEMINI_MODEL; odd characters are dropped", () => {
  assert.equal(m.placeModel({ GEMINI_MODEL: "gemini-3.8-flash" }), "gemini-3.8-flash");
  assert.equal(m.placeModel({ GEMINI_MODEL: "a", GEMINI_PLACE_MODEL: "gemini-3.5-flash-lite" }), "gemini-3.5-flash-lite");
  assert.equal(m.sttModel({ GEMINI_STT_MODEL: "gemini-3.8-flash/../x" }), "gemini-3.8-flash..x");
  assert.equal(m.liveModel({ GEMINI_LIVE_MODEL: "gemini-3.8-live-extended-thinking" }), "gemini-3.8-live-extended-thinking");
  assert.equal(m.liveModel({ GEMINI_MODEL: "gemini-3.6-flash" }), "gemini-3.8-live", "a text model never becomes the Live model");
});

test("quick thinking uses the setting each model family accepts", () => {
  assert.deepEqual(m.quickThinking("gemini-2.5-flash"), { thinkingBudget: 0 });
  assert.deepEqual(m.quickThinking("gemini-3.6-flash"), { thinkingLevel: "minimal" });
  assert.deepEqual(m.quickThinking("gemini-3.5-flash-lite"), { thinkingLevel: "minimal" });
  assert.deepEqual(m.quickThinking("gemini-3.8-flash"), { thinkingLevel: "low" });
});
