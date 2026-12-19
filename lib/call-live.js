"use strict";
/* Gemini Live as the voice of a GoRide call: the caller talks, Gemini answers by voice in their language
 * (3.x Live models list Nepali `ne` and Maithili `mai`), and Gemini calls GoRide's tools to find the places,
 * price the trip, book it or hand the call to a person. GoRide still decides what can be booked:
 *  - quote_trip runs the place AI on each end and only returns a fare when both are sure;
 *  - book_ride is refused unless the caller's own last words (Gemini's input transcription) are a clear yes,
 *    and the server finds both places again before booking.
 * The browser talks to Gemini directly with a one-use token from POST /api/calls/live/token, so the API key
 * never leaves the server. Without GEMINI_API_KEY, or when the free tier is busy, the call page uses the
 * step-by-step call flow (lib/call-agent.js) instead. See docs/CALL_BOOKING.md. */

const agent = require("./call-agent");

const geminiModels = require("./gemini-models");
const DEFAULT_MODEL = geminiModels.DEFAULTS.live;
const VEHICLES = ["Bike", "Car", "Auto / E-rickshaw"];

function liveModel(env = process.env) {
  return geminiModels.liveModel(env);
}

function systemInstruction(lang) {
  const language = lang === "en" ? "English" : lang === "mai" ? "Maithili (or Nepali if the caller switches)" : "Nepali";
  return [
    "You are GoRide's phone assistant in Biratnagar, Nepal. Callers often have basic phones and no internet.",
    `Speak ${language}, short and warm, one question at a time. Answer in the language the caller uses.`,
    "Goal: book one ride. You need a pickup and a destination (landmarks like chowk, mandir, hospital, school,",
    "with words like pachhadi/behind, agadi/front, najik/near) and a vehicle: Bike (default), Auto or Car. Payment is cash.",
    "Always call quote_trip with the caller's own words for both places before saying any place or fare.",
    "If quote_trip says an end is unsure, read out its options and ask which one. Never invent a place or a fare.",
    "When quote_trip returns a fare, read back pickup, destination, vehicle and fare, and ask for a clear yes.",
    "Call book_ride only right after the caller clearly says yes to that read-back. Then read the ride number and fare,",
    "say they will get an SMS when a driver accepts, and say goodbye.",
    "Call hand_over if the caller asks for a person, if a place is still unclear after two tries, if book_ride",
    "fails, or if the call is about anything other than booking a ride. Say you are passing them to the GoRide team.",
    "Never ask for passwords, codes, card or bank details."
  ].join(" ");
}

const TOOLS = [{
  functionDeclarations: [
    {
      name: "quote_trip",
      description: "Find the pickup and destination in Biratnagar from the caller's words and price the ride. Books nothing.",
      parameters: {
        type: "OBJECT",
        properties: {
          pickup: { type: "STRING", description: "Pickup in the caller's own words, any language or script." },
          destination: { type: "STRING", description: "Destination in the caller's own words." },
          vehicle: { type: "STRING", enum: VEHICLES, description: "Bike unless the caller asked for Auto or Car." }
        },
        required: ["pickup", "destination"]
      }
    },
    {
      name: "book_ride",
      description: "Book the ride the caller just confirmed with a clear yes. Use the exact place names quote_trip returned.",
      parameters: {
        type: "OBJECT",
        properties: {
          pickup: { type: "STRING" },
          destination: { type: "STRING" },
          vehicle: { type: "STRING", enum: VEHICLES }
        },
        required: ["pickup", "destination", "vehicle"]
      }
    },
    {
      name: "hand_over",
      description: "Pass the call to a person on the GoRide team.",
      parameters: { type: "OBJECT", properties: { reason: { type: "STRING" } }, required: ["reason"] }
    }
  ]
}];

function oneEnd(result) {
  if (!result) return null;
  if (result.mode === "trip") return result.destination || result.pickup || null;
  return result.place || null;
}

function describe(r) {
  if (!r || agent.lost(r)) return { status: "not_found", options: agent.options(r).map(o => o.name) };
  if (agent.sure(r)) return { status: "sure", name: r.bookingName, spoken: r.name || r.bookingName, lat: Number(r.lat), lng: Number(r.lng) };
  return { status: "unsure", options: agent.options(r).map(o => o.bookingName) };
}

/** One end: an exact GoRide place name (an option read out earlier) first, then the place AI. */
async function findEnd(text, deps) {
  if (!text) return { status: "not_found", options: [] };
  const exact = deps.exact ? await deps.exact(text) : null;
  if (exact) return { status: "sure", name: exact.name, spoken: exact.name, lat: Number(exact.lat), lng: Number(exact.lng) };
  return describe(oneEnd(await deps.understand(text)));
}

/** quote_trip: { pickup, destination, vehicle? } -> what GoRide found for each end, and the fare when both are sure. */
async function quoteTrip(args, deps) {
  const pickupText = String(args?.pickup || "").slice(0, 200);
  const destinationText = String(args?.destination || "").slice(0, 200);
  const vehicle = VEHICLES.includes(args?.vehicle) ? args.vehicle : "Bike";
  const [pickup, destination] = await Promise.all([findEnd(pickupText, deps), findEnd(destinationText, deps)]);
  const out = { pickup: strip(pickup), destination: strip(destination), vehicle };
  if (pickup.status === "sure" && destination.status === "sure") {
    if (pickup.name === destination.name) return { ...out, ok: false, problem: "Pickup and destination are the same place. Ask where they are going." };
    const q = deps.quote(vehicle, pickup, destination);
    if (!q) return { ...out, ok: false, problem: "This trip can't be priced. Hand the call over." };
    return { ...out, ok: true, fare: q.fare, currency: "NPR", payment: "Cash" };
  }
  return { ...out, ok: false, problem: "Ask the caller about the end that is not sure, reading out its options if any." };
}
function strip(end) { const { lat, lng, ...rest } = end; return rest; }

/**
 * book_ride, checked before anything is booked: the caller's last words must be a clear yes, and both places
 * must still be sure. Returns { ok: true, pickup, destination, vehicle, pickupPhrase } or { ok: false, reason }.
 */
async function checkBooking(args, lastCallerWords, deps) {
  if (!agent.saidYes(lastCallerWords)) return { ok: false, reason: "no_clear_yes" };
  const vehicle = VEHICLES.includes(args?.vehicle) ? args.vehicle : null;
  if (!vehicle) return { ok: false, reason: "bad_vehicle" };
  const quote = await quoteTrip(args, deps);
  if (!quote.ok) return { ok: false, reason: "places_not_sure" };
  return { ok: true, pickup: quote.pickup.name, destination: quote.destination.name, vehicle, fare: quote.fare, pickupPhrase: String(args.pickup || "").slice(0, 200) };
}

/** A one-use token the browser opens one Gemini Live session with (the API key stays on the server). */
async function createLiveToken({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const apiKey = String(env.GEMINI_API_KEY || "");
  if (!apiKey) throw Object.assign(new Error("Gemini Live is not configured."), { code: "LIVE_NOT_CONFIGURED" });
  const model = liveModel(env);
  const base = { uses: 1, expireTime: new Date(now + 30 * 60 * 1000).toISOString(), newSessionExpireTime: new Date(now + 2 * 60 * 1000).toISOString() };
  const post = body => fetchImpl("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  let response;
  try {
    // Lock the token to the Live model; if this API version rejects the lock, a plain one-use token still works.
    response = await post({ ...base, bidiGenerateContentSetup: { model: "models/" + model } });
    if (response.status === 400) response = await post(base);
  } catch {
    throw Object.assign(new Error("Gemini could not be reached."), { code: "LIVE_UNAVAILABLE" });
  }
  if (response.status === 429) throw Object.assign(new Error("Gemini's free tier is busy right now."), { code: "LIVE_BUSY" });
  if (!response.ok) throw Object.assign(new Error("Gemini did not issue a Live token."), { code: "LIVE_UNAVAILABLE", status: response.status });
  const payload = await response.json().catch(() => ({}));
  if (!payload.name) throw Object.assign(new Error("Gemini returned no Live token."), { code: "LIVE_UNAVAILABLE" });
  return { token: String(payload.name), model, expiresAt: base.expireTime };
}

module.exports = { createLiveToken, liveModel, systemInstruction, TOOLS, quoteTrip, checkBooking, DEFAULT_MODEL };
