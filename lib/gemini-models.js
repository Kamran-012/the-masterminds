"use strict";
/* Which Gemini models GoRide asks for, in one place.
 *
 * Gemini 2.5 models are only served to projects that used them before, so a new API key gets 404 for
 * gemini-2.5-flash. The defaults are current models from Google's model list (Dec 2026):
 *  - place AI pick: gemini-3.5-flash-lite (Google's fastest current text model; 3.6 Flash ran past the
 *    place AI's time limit on every live request)
 *  - speech to text and demand insights: gemini-3.6-flash (thinking set to minimal)
 *  - a whole recorded phone call: gemini-3.5-flash-lite (3.6 Flash took over 45 s on one live call recording)
 *  - phone booking parser: gemini-3.5-flash-lite
 *  - Gemini Live voice: gemini-3.8-live (Google's default Live API model; lists Nepali and Maithili)
 * Any of them can be changed in the environment without a code change:
 *   GEMINI_MODEL (all text models), GEMINI_PLACE_MODEL, GEMINI_STT_MODEL, GEMINI_VOICE_MODEL, GEMINI_LIVE_MODEL,
 *   GEMINI_RECORDING_MODEL. */

const DEFAULTS = {
  text: "gemini-3.6-flash",
  place: "gemini-3.5-flash-lite",
  voiceParser: "gemini-3.5-flash-lite",
  recording: "gemini-3.5-flash-lite",
  live: "gemini-3.8-live"
};

function safe(id) { return String(id || "").replace(/[^\w.-]/g, ""); }

function pick(env, keys, fallback) {
  for (const key of keys) if (env[key]) return safe(env[key]);
  return fallback;
}

const textModel = (env = process.env) => pick(env, ["GEMINI_MODEL"], DEFAULTS.text);
const placeModel = (env = process.env) => pick(env, ["GEMINI_PLACE_MODEL"], DEFAULTS.place);
const sttModel = (env = process.env) => pick(env, ["GEMINI_STT_MODEL", "GEMINI_MODEL"], DEFAULTS.text);
const voiceParserModel = (env = process.env) => pick(env, ["GEMINI_VOICE_MODEL"], DEFAULTS.voiceParser);
const recordingModel = (env = process.env) => pick(env, ["GEMINI_RECORDING_MODEL"], DEFAULTS.recording);
const liveModel = (env = process.env) => pick(env, ["GEMINI_LIVE_MODEL"], DEFAULTS.live);

/** The least thinking each model accepts, for quick answers: 2.5 takes a budget of 0; 3.x takes a level,
 * where gemini-3.8-flash starts at "low" and the others accept "minimal". */
function quickThinking(model) {
  const m = String(model || "");
  if (/^gemini-2\.5/.test(m)) return { thinkingBudget: 0 };
  if (/^gemini-3\.8-flash(?!-lite)/.test(m) || /pro/.test(m)) return { thinkingLevel: "low" };
  return { thinkingLevel: "minimal" };
}

module.exports = { DEFAULTS, textModel, placeModel, sttModel, voiceParserModel, recordingModel, liveModel, quickThinking };
