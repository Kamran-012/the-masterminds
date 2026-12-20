"use strict";
/* Speech to text for phone calls with Gemini: a short recording of what the caller said becomes text in the
 * language and script they spoke (Nepali, Maithili or English). Browsers' own speech recognition has no
 * Maithili, so this is the better path when GEMINI_API_KEY is set. Without the key, or when Gemini's free tier
 * is busy, it throws a code the call desk uses to fall back to the browser's speech recognition. */

const geminiModels = require("./gemini-models");
const MAX_AUDIO_BYTES = 1024 * 1024; // about a minute of compressed speech
const AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/wav", "audio/mp3", "audio/mpeg", "audio/mp4", "audio/aac", "audio/flac"];

function sttError(code, message, status) {
  const error = new Error(message);
  error.code = code;
  if (status) error.status = status;
  return error;
}

/** Check a base64 recording from the browser; returns { mimeType, data }. */
function checkAudio({ audio, mimeType }) {
  const type = String(mimeType || "").toLowerCase().split(";")[0].trim();
  if (!AUDIO_TYPES.includes(type)) throw sttError("BAD_AUDIO", "Send a webm, ogg, wav, mp3, mp4, aac or flac recording.");
  const data = String(audio || "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw sttError("BAD_AUDIO", "The recording is empty or not base64.");
  if (Math.floor(data.length * 3 / 4) > MAX_AUDIO_BYTES) throw sttError("AUDIO_TOO_LARGE", "The recording is too long. Keep each turn under a minute.");
  return { mimeType: type, data };
}

const PROMPT = [
  "This is one turn of a phone call to GoRide, a ride booking service in Biratnagar, Nepal.",
  "Transcribe exactly what the caller said, in the language and script they used: Nepali or Maithili in Devanagari,",
  "English in Latin letters. Keep place names as spoken (chowk, mandir, hospital, school, college).",
  "Do not translate, answer or add anything. If there is no speech, return an empty transcript."
].join(" ");

/** timeoutMs: 15 s fits one turn on the call desk; a whole recorded call needs longer (lib/call-recording.js). */
/** places: optional comma-separated Biratnagar place names (lib/call-vocabulary.js). With it, Gemini spells
 * places as listed and also returns the pickup, drop-off and vehicle it heard, for a whole recorded call. */
async function transcribe({ audio, mimeType, lang, env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 15000, maxChars = 400, model: modelId, places = "" }) {
  const apiKey = String(env.GEMINI_API_KEY || "");
  if (!apiKey) throw sttError("STT_NOT_CONFIGURED", "Gemini speech to text is not configured.");
  const clip = checkAudio({ audio, mimeType });
  const model = modelId || geminiModels.sttModel(env);
  const hint = lang === "en" ? " The caller was asked to speak English." : lang === "mai" ? " The caller may speak Maithili." : " The caller may speak Nepali.";
  const trip = places ? [
    " The recording may start with GoRide's own recorded greeting played to the caller; leave that out of the",
    "transcript and write only what the caller says after it.",
    "The caller is booking a ride and says where from and where to, usually as 'X bata Y' (from X to Y),",
    "maybe with bike or car. The line is a noisy phone call, so listen for these Biratnagar place names and, when",
    "you hear one or something close to it, write it exactly as spelled here: " + places + ".",
    "Also fill pickup and destination with the place names from that list the caller meant (empty if not said",
    "or not on the list), and vehicle as bike, car or empty."
  ].join(" ") : "";
  const schema = places
    ? { type: "OBJECT", properties: { transcript: { type: "STRING" }, pickup: { type: "STRING" }, destination: { type: "STRING" }, vehicle: { type: "STRING" } }, required: ["transcript"] }
    : { type: "OBJECT", properties: { transcript: { type: "STRING" } }, required: ["transcript"] };
  let response;
  try {
    response = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: PROMPT + hint + trip }, { inline_data: { mime_type: clip.mimeType, data: clip.data } }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: places ? 512 : 256,
          thinkingConfig: geminiModels.quickThinking(model),
          responseMimeType: "application/json",
          responseJsonSchema: schema
        }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    if (error && error.name === "TimeoutError") throw sttError("STT_UNAVAILABLE", "Gemini took longer than " + Math.round(timeoutMs / 1000) + " seconds.");
    throw sttError("STT_UNAVAILABLE", "Gemini could not be reached.");
  }
  if (response.status === 429) throw sttError("STT_BUSY", "Gemini's free tier is busy right now.", 429);
  if (!response.ok) throw sttError("STT_UNAVAILABLE", "Gemini could not transcribe this turn.", response.status);
  let parsed = {};
  try {
    const payload = await response.json();
    const raw = (payload?.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("").trim();
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    throw sttError("STT_UNAVAILABLE", "Gemini returned an unreadable transcript.");
  }
  const tidy = (value, max) => String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  const result = { transcript: tidy(parsed.transcript, maxChars), model };
  if (places) {
    result.pickup = tidy(parsed.pickup, 80);
    result.destination = tidy(parsed.destination, 80);
    result.vehicle = /^(bike|car)$/i.test(tidy(parsed.vehicle, 10)) ? tidy(parsed.vehicle, 10).toLowerCase() : "";
  }
  return result;
}

module.exports = { transcribe, checkAudio, MAX_AUDIO_BYTES };
