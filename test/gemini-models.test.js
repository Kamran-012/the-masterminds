"use strict";
// lib/gemini-models.js: current model IDs by default (2.5 answers 404 for new API keys), overridable by env.
const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("../lib/gemini-models");

test("defaults are current models, not the 2.5 family that new keys can't use", () => {
  assert.equal(m.placeModel({}), "gemini-3.5-flash-lite", "the fastest model, so the place AI answers in time");
  assert.equal(m.sttModel({}), "gemini-3.6-flash");
  assert.equal(m.textModel({}), "gemini-3.6-flash");
  assert.equal(m.voiceParserModel({}), "gemini-3.5-flash-lite");
  assert.equal(m.liveModel({}), "gemini-3.8-live");
  for (const id of Object.values(m.DEFAULTS)) assert.doesNotMatch(id, /gemini-2\.5/);
});

test("env vars choose the model: specific first, then GEMINI_MODEL; odd characters are dropped", () => {
  assert.equal(m.placeModel({ GEMINI_PLACE_MODEL: "gemini-3.6-flash" }), "gemini-3.6-flash");
  assert.equal(m.placeModel({ GEMINI_MODEL: "gemini-3.8-flash" }), "gemini-3.5-flash-lite", "a slower general model never slows the place AI");
  assert.equal(m.sttModel({ GEMINI_MODEL: "gemini-3.8-flash" }), "gemini-3.8-flash");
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

test("the place AI asks the fast model for a short answer, with minimal thinking and a 6 second limit", async () => {
  const llm = require("../lib/place-llm");
  let sent;
  const out = await llm.choose("Bhatta chowk bata Rani Mandir", [
    { field: "pickup", text: "Bhatta chowk", candidates: [{ id: "curated:x", name: "Bhatta Chowk", category: "landmark", score: 0.9 }] }
  ], {
    env: { GEMINI_API_KEY: "k" },
    fetchImpl: async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ pickup: { id: "curated:x", confidence: 0.9 } }) }] } }] }) };
    }
  });
  assert.equal(out.used, true);
  assert.match(sent.url, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.deepEqual(sent.body.generationConfig.thinkingConfig, { thinkingLevel: "minimal" });
  assert.equal(sent.body.generationConfig.maxOutputTokens, 300);
  assert.equal(llm.settings({}).timeoutMs, 6000);
  assert.equal(llm.settings({ PLACE_LLM_TIMEOUT_MS: "3000" }).timeoutMs, 3000);
});

test("Bhatta Chowk is a known place in Nepali, Devanagari and common misspellings", () => {
  const ai = require("../lib/place-ai");
  for (const text of ["Bhatta chowk bata Rani Mandir", "भट्टा चोकबाट कोशी अस्पताल", "bhata chok bata traffic chowk"]) {
    const out = ai.understand({ text }, { limit: 5, llm: false });
    assert.equal(out.pickup.status, "matched", text);
    assert.equal(out.pickup.name, "Bhatta Chowk", text);
  }
});
