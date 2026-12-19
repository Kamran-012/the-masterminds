"use strict";
/* LLM step of the place AI: Gemini picks pickup/destination ONLY from the
 * retrieved candidates and states a confidence. Anything it answers outside the
 * candidate lists is rejected. Callers fall back to the rules choice whenever
 * this returns an error, so a missing key, a timeout or a bad answer never
 * breaks a request.
 *
 * Sent to Google: the caller's place words and public map data about the
 * candidates. Never phone numbers, names or ride data. */

const geminiModels = require("./gemini-models");
const DEFAULT_MODEL = geminiModels.DEFAULTS.place;
const DEFAULT_TIMEOUT_MS = 6000; // a cold call to Gemini can take a few seconds; the rules answer if it runs out

function settings(env = process.env) {
  return {
    apiKey: String(env.GEMINI_API_KEY || ""),
    model: geminiModels.placeModel(env),
    timeoutMs: Math.max(500, Math.min(15000, Number(env.PLACE_LLM_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS))
  };
}

const FIELD_HELP = {
  place: "the one place the caller described",
  pickup: "where the caller wants to be picked up",
  destination: "where the caller wants to go"
};

/** Prompt text. Candidates are listed with their ids; only those ids are valid answers. */
function buildPrompt(utterance, mentions) {
  const lines = [
    "You resolve place descriptions for GoRide, a ride service in Biratnagar, Nepal.",
    "Callers speak Nepali, Maithili, Hindi or English, often mixed, and speech recognition makes spelling errors.",
    "Relative words: pachhadi/pichhe/pachhu = behind, agadi/aage/samne = in front, najik/nera/paas/lag = near,",
    "bata/dekhi/se = from, samma/tak/jana/jaib = to. A relative word means the spot is next to the named place: still choose that place.",
    "",
    "Rules:",
    "- For each field choose exactly one candidate id from THAT field's list, or null if none fits.",
    "- Never invent ids, names or coordinates.",
    "- confidence is your probability (0 to 1) that the chosen id is the place the caller means. Be honest: use low values when unsure,",
    "  when two candidates fit equally, or when the words only partly match. Use null with low confidence when nothing fits.",
    "- rules_score is a spelling-match score from a simpler system; you may disagree with it.",
    "",
    `Caller said: ${JSON.stringify(utterance)}`
  ];
  for (const m of mentions) {
    lines.push("", `Field "${m.field}" (${FIELD_HELP[m.field]}). Words for this field: ${JSON.stringify(m.text)}`);
    if (m.relation) lines.push(`Relation heard: ${m.relation.type} ("${m.relation.word}")`);
    if (!m.candidates.length) lines.push("  (no candidates: answer null)");
    for (const c of m.candidates) {
      const bits = [`id=${c.id}`, `name=${JSON.stringify(c.name)}`];
      if (c.nameNe) bits.push(`devanagari=${JSON.stringify(c.nameNe)}`);
      bits.push(`type=${c.category}`);
      if (c.ward) bits.push(`ward=${c.ward}`);
      if (c.near) bits.push(`near=${JSON.stringify(c.near)}`);
      if (c.trips) bits.push(`learned_from_trips=${c.trips}`);
      bits.push(`rules_score=${c.score}`);
      lines.push("  - " + bits.join(", "));
    }
  }
  return lines.join("\n");
}

function responseSchema(fields) {
  const choice = {
    type: "OBJECT",
    properties: {
      id: { type: "STRING", nullable: true },
      confidence: { type: "NUMBER" },
      reason: { type: "STRING", description: "At most 8 words." }
    },
    required: ["id", "confidence"]
  };
  return { type: "OBJECT", properties: Object.fromEntries(fields.map(f => [f, choice])), required: fields };
}

/**
 * Ask Gemini to choose. mentions: [{ field, text, relation, candidates: [{ id, name, nameNe, category, ward, near, trips, score }] }]
 * Returns { used, model, ms, error, choices: { field: { id, confidence, reason } } }.
 */
async function choose(utterance, mentions, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const { apiKey, model, timeoutMs } = settings(env);
  const base = { used: false, model: apiKey ? model : null, ms: null, error: null, choices: {} };
  if (!apiKey) return { ...base, error: "no_key" };
  const asked = mentions.filter(m => m.candidates.length);
  if (!asked.length) return { ...base, error: "no_candidates" };
  const started = Date.now();
  let payload;
  try {
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: buildPrompt(utterance, asked) }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: responseSchema(asked.map(m => m.field)),
          maxOutputTokens: 300,
          thinkingConfig: geminiModels.quickThinking(model)
        }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return { ...base, ms: Date.now() - started, error: `http_${response.status}` };
    payload = await response.json();
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    return { ...base, ms: Date.now() - started, error: timedOut ? "timeout" : "unreachable" };
  }
  const ms = Date.now() - started;
  let parsed;
  try {
    const text = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("") || "";
    parsed = JSON.parse(text);
  } catch {
    return { ...base, ms, error: "bad_answer" };
  }
  const choices = {};
  for (const m of asked) {
    const answer = parsed?.[m.field];
    if (!answer || typeof answer !== "object") return { ...base, ms, error: "bad_answer" };
    const confidence = Number(answer.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return { ...base, ms, error: "bad_answer" };
    const id = answer.id === null || answer.id === undefined || answer.id === "" || answer.id === "null" ? null : String(answer.id);
    // Only ids from this field's own candidate list are accepted.
    if (id !== null && !m.candidates.some(c => c.id === id)) return { ...base, ms, error: "bad_answer" };
    choices[m.field] = { id, confidence: Math.round(confidence * 100) / 100, reason: String(answer.reason || "").slice(0, 200) };
  }
  return { used: true, model, ms, error: null, choices };
}

module.exports = { choose, buildPrompt, settings, DEFAULT_MODEL };
