"use strict";
/* Book a ride by phone call, in Nepali, Maithili or English.
 *
 * Each turn is one thing the caller said, already turned into text by speech recognition (the call
 * desk page in the browser, or a telephony provider). The place AI (lib/place-rag.js) finds the pickup
 * and the destination. When it is sure of both, GoRide reads the trip and fare back and books only
 * after a clear "yes". When it is not sure it asks once more, offering the closest places; after two
 * misses, or when the caller asks for a person, it hands the call to a person.
 *
 * Pure: the server passes in understand(text) and quote(vehicle, from, to). The conversation state is a
 * small plain object the caller of this module keeps between turns (see docs/CALL_BOOKING.md). */

const BOOK_FROM = 0.8; // an end is accepted at this confidence when the place AI matched it
const LOST_BELOW = 0.5; // below this an end counts as not understood
const MAX_MISSES = 2; // misunderstood turns before a person takes over
const MAX_TURNS = 12;

const VEHICLES = [
  ["Car", ["car", "kar", "taxi", "gadi", "gaadi", "jeep", "कार", "ट्याक्सी", "गाडी", "गाड़ी"]],
  ["Auto / E-rickshaw", ["auto", "tempo", "rickshaw", "riksha", "toto", "e-rickshaw", "अटो", "टेम्पो", "रिक्सा", "रिक्शा", "टोटो"]],
  ["Bike", ["bike", "baik", "motorbike", "motorcycle", "scooter", "scooty", "बाइक", "मोटरसाइकल", "मोटरसाइकिल"]]
];
// Short answers in Nepali, Maithili, Hindi-style speech recognition output and English.
const YES = ["हो", "हजुर", "हुन्छ", "हुन्‍छ", "ठिक", "ठीक", "पक्का", "गर्नुहोस्", "हाँ", "हँ", "हं", "जी", "बेस",
  "ho", "hajur", "huncha", "hunchha", "thik", "theek", "pakka", "yes", "yeah", "yep", "ok", "okay", "sure", "confirm", "correct", "haan", "han", "ji"];
const NO = ["होइन", "हैन", "हुँदैन", "पर्दैन", "नाइँ", "नहीं", "नहि", "hoina", "haina", "hudaina", "pardaina", "nahi", "no", "nope", "wrong", "galat", "गलत"];
const CANCEL = ["रद्द", "चाहिँदैन", "चाहिदैन", "cancel", "radda", "chahidaina", "stop", "बन्द"];
const PERSON = ["मान्छे", "मानिस", "अपरेटर", "person", "human", "operator", "agent", "staff", "manche", "manchhe", "मनुष्य", "आदमी"];
const ORDINALS = [
  ["पहिलो", "एक", "first", "one", "pahilo", "ek", "1", "१"],
  ["दोस्रो", "दुई", "second", "two", "dosro", "dui", "2", "२"],
  ["तेस्रो", "तीन", "third", "three", "tesro", "tin", "3", "३"]
];
const REL_NE = { behind: "पछाडि", front: "अगाडि", opposite: "सामुन्ने", near: "नजिक", inside: "भित्र" };

function words(text) {
  return String(text || "").toLowerCase().replace(/[।॥]/g, " ").split(/[\s,.;:!?()"'-]+/).filter(Boolean);
}
function hasAny(list, vocab) { return list.some(w => vocab.includes(w)); }
function phraseHas(text, vocab) {
  const t = " " + String(text || "").toLowerCase() + " ";
  return vocab.some(v => v.length > 2 && t.includes(v));
}

function vehicleIn(text) {
  const list = words(text);
  for (const [vehicle, keys] of VEHICLES) if (hasAny(list, keys)) return vehicle;
  return "";
}
function withoutVehicle(text) {
  const all = VEHICLES.flatMap(([, keys]) => keys);
  return String(text).split(/\s+/).filter(w => !all.includes(w.toLowerCase().replace(/[,.!?।]/g, ""))).join(" ").trim();
}

function sure(r) { return Boolean(r && r.status === "matched" && Number(r.confidence) >= BOOK_FROM && r.bookingName); }
function lost(r) { return !r || r.status === "not_found" || !(Number(r.confidence) >= LOST_BELOW); }

function place(r) {
  return { name: r.name || r.bookingName, bookingName: r.bookingName, lat: Number(r.lat), lng: Number(r.lng), relation: r.relation?.type || "", phrase: String(r.text || "").slice(0, 200) };
}
/** Up to three closest places to offer, each bookable as it stands. */
function options(r) {
  const seen = new Set();
  const out = [];
  for (const c of (r && r.candidates) || []) {
    if (!c || !c.bookingName || !Number.isFinite(Number(c.lat)) || !Number.isFinite(Number(c.lng)) || seen.has(c.bookingName)) continue;
    seen.add(c.bookingName);
    const near = /\(near ([^)]*)\)\s*$/i.exec(String(c.label || ""));
    out.push({ name: c.name || c.bookingName, near: near ? near[1] : "", bookingName: c.bookingName, lat: Number(c.lat), lng: Number(c.lng) });
    if (out.length >= 3) break;
  }
  return out;
}
function optionLabel(o, en) { return o.near ? (en ? `${o.name} near ${o.near}` : `${o.near} नजिकको ${o.name}`) : o.name; }

/** Split a place AI answer into the two ends; a single place fills the end we asked for. */
function ends(result, asking) {
  if (!result) return {};
  if (result.mode === "trip") return { pickup: result.pickup || null, destination: result.destination || null };
  const end = result.fieldHint === "pickup" || result.fieldHint === "destination" ? result.fieldHint : asking;
  return end ? { [end]: result.place || null } : {};
}

/* ------------------------------- what GoRide says ------------------------------- */
// Replies are in Nepali for Nepali and Maithili callers (Maithili speech is understood; the replies are
// Nepali, which Biratnagar's Maithili speakers follow) and in English for English callers.

function spokenPlace(p) {
  return p.name + (p.relation && REL_NE[p.relation] ? " " + REL_NE[p.relation] : "");
}
function vehicleWord(v, en) {
  if (en) return v === "Auto / E-rickshaw" ? "auto" : v.toLowerCase();
  return v === "Car" ? "कार" : v === "Auto / E-rickshaw" ? "अटो" : "बाइक";
}

const SAY = {
  greet: en => en ? "Welcome to GoRide. Where should we pick you up, and where are you going?"
    : "नमस्कार, GoRide मा स्वागत छ। कहाँबाट कहाँ जाने हो, भन्नुहोस्।",
  askPickup: (en, d) => en ? `Going to ${d.name}. Where should we pick you up?` : `${d.name} जाने। तपाईंलाई कहाँबाट लिने?`,
  askDestination: (en, p) => en ? `Pickup at ${p.name}. Where are you going?` : `${spokenPlace(p)} बाट। कहाँ जाने हो?`,
  choose: (en, end, opts) => {
    const list = opts.map((o, i) => en ? `${["first", "second", "third"][i]}, ${optionLabel(o, true)}` : `${["पहिलो", "दोस्रो", "तेस्रो"][i]}, ${optionLabel(o)}`).join("; ");
    return en ? `Which ${end === "pickup" ? "pickup" : "destination"} do you mean? ${list}. Say the name or first, second or third.`
      : `${end === "pickup" ? "पिकअप" : "जाने ठाउँ"} कुन हो? ${list}। नाम वा पहिलो, दोस्रो भन्नुहोस्।`;
  },
  again: en => en ? "Sorry, I didn't catch the place. Please say a nearby landmark, like a chowk, temple, school or hospital."
    : "माफ गर्नुहोस्, ठाउँ बुझिनँ। नजिकको चिनिने ठाउँ, जस्तै चोक, मन्दिर, स्कूल वा अस्पताल भन्नुहोस्।",
  same: en => en ? "Pickup and destination are the same place. Where are you going?" : "पिकअप र जाने ठाउँ एउटै भयो। कहाँ जाने हो?",
  confirm: (en, s) => en
    ? `From ${s.pickup.name} to ${s.destination.name}, by ${vehicleWord(s.vehicle, true)}, fare ${s.fare} rupees, cash. Shall I book it? Say yes or no.`
    : `${spokenPlace(s.pickup)} बाट ${s.destination.name}, ${vehicleWord(s.vehicle)}, भाडा ${s.fare} रुपैयाँ, नगद। बुक गरूँ? हो वा होइन भन्नुहोस्।`,
  yesNo: en => en ? "Please say yes to book, or no to change it." : "बुक गर्न हो, सच्याउन होइन भन्नुहोस्।",
  restart: en => en ? "Okay. Tell me again: from where to where?" : "ठीक छ। फेरि भन्नुहोस्, कहाँबाट कहाँ जाने?",
  booked: (en, s, ride) => en
    ? `Booked. Your ride number is ${ride.rideId}, fare ${ride.fare} rupees. We are finding a driver, and you will get an SMS when one accepts. Thank you.`
    : `बुक भयो। राइड नम्बर ${ride.rideId}, भाडा ${ride.fare} रुपैयाँ। ड्राइभर खोज्दैछौं, ड्राइभरले स्वीकार गरेपछि SMS आउँछ। धन्यवाद।`,
  active: en => en ? "This number already has a GoRide ride in progress. I'm passing you to a person now."
    : "यो नम्बरबाट अर्को राइड चलिरहेको छ। म तपाईंलाई हाम्रो साथीसँग जोड्दैछु।",
  handoff: en => en ? "I'll pass you to a person from the GoRide team now. Please stay on the line."
    : "म तपाईंलाई GoRide टिमको साथीसँग जोड्दैछु। कृपया लाइनमै रहनुहोस्।",
  cancelled: en => en ? "Okay, nothing was booked. Thank you for calling GoRide." : "ठीक छ, केही बुक गरिएन। GoRide लाई फोन गर्नुभएकोमा धन्यवाद।"
};

/* ------------------------------- the conversation ------------------------------- */

function newState(lang) {
  return { v: 1, lang: lang === "en" ? "en" : lang === "mai" ? "mai" : "ne", stage: "trip", pickup: null, destination: null, vehicle: "", fare: null, asking: "", options: [], misses: 0, turns: 0 };
}

/** Accept only the shape this module writes; anything else starts a fresh call. */
function checkState(state, lang) {
  if (!state || typeof state !== "object" || state.v !== 1 || !["trip", "confirm", "done"].includes(state.stage)) return newState(lang);
  const okPlace = p => p && typeof p.bookingName === "string" && Number.isFinite(p.lat) && Number.isFinite(p.lng);
  const out = {
    ...newState(state.lang || lang),
    stage: state.stage,
    pickup: okPlace(state.pickup) ? state.pickup : null,
    destination: okPlace(state.destination) ? state.destination : null,
    vehicle: VEHICLES.some(([v]) => v === state.vehicle) ? state.vehicle : "",
    fare: Number.isFinite(state.fare) ? state.fare : null,
    asking: ["pickup", "destination"].includes(state.asking) ? state.asking : "",
    options: Array.isArray(state.options) ? state.options.filter(o => o && typeof o.bookingName === "string" && Number.isFinite(o.lat) && Number.isFinite(o.lng)).slice(0, 3) : [],
    misses: Math.min(Number(state.misses) || 0, MAX_MISSES),
    turns: Math.min(Number(state.turns) || 0, MAX_TURNS)
  };
  // A read-back needs both ends, a vehicle and a fare; anything less goes back to asking for the trip.
  if (out.stage === "confirm" && !(out.pickup && out.destination && out.vehicle && out.fare !== null)) out.stage = "trip";
  return out;
}

/** Which offered option the caller picked: by ordinal word or by saying (part of) its name. */
function pickOption(text, opts) {
  const list = words(text);
  for (let i = 0; i < Math.min(opts.length, ORDINALS.length); i += 1) if (hasAny(list, ORDINALS[i])) return opts[i];
  const t = String(text).toLowerCase();
  const byNear = opts.filter(o => o.near && t.includes(o.near.toLowerCase()));
  if (byNear.length === 1) return byNear[0];
  const byName = opts.filter(o => t.includes(String(o.name).toLowerCase()));
  return byName.length === 1 ? byName[0] : null;
}

/**
 * One caller turn.
 * input: { transcript, state?, lang? }  ("" transcript with no state starts the call with a greeting)
 * deps: { understand(text) -> place AI answer, quote(vehicle, from, to) -> { fare } | null }
 * Returns { action, say, state, booking? }; action is listen | confirm | book | handoff | end.
 * "book" means: the caller said yes; book booking and then call bookedSay() for the last words.
 */
async function handleCallTurn(input, deps) {
  const fresh = !input.state;
  const s = checkState(input.state, input.lang);
  const en = s.lang === "en";
  const text = String(input.transcript || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 400);
  if (fresh && !text) return { action: "listen", say: SAY.greet(en), state: s };
  if (s.stage === "done") return { action: "end", say: SAY.cancelled(en), state: s };
  s.turns += 1;
  const list = words(text);
  const handoff = reason => ({ action: "handoff", reason, say: SAY.handoff(en), state: { ...s, stage: "done" } });

  if (phraseHas(text, PERSON) || hasAny(list, PERSON)) return handoff("asked_for_person");
  if (hasAny(list, CANCEL) && s.stage !== "confirm") return { action: "end", reason: "cancelled", say: SAY.cancelled(en), state: { ...s, stage: "done" } };
  if (s.turns > MAX_TURNS) return handoff("too_long");
  if (!text) {
    s.misses += 1;
    if (s.misses >= MAX_MISSES) return handoff("silence");
    return { action: "listen", say: s.stage === "confirm" ? SAY.yesNo(en) : SAY.again(en), state: s };
  }

  if (s.stage === "confirm") {
    const v = vehicleIn(text);
    if (v && v !== s.vehicle) {
      s.vehicle = v;
      const q = deps.quote(v, s.pickup, s.destination);
      if (!q) return handoff("no_quote");
      s.fare = q.fare;
      return { action: "confirm", say: SAY.confirm(en, s), state: s };
    }
    const yes = hasAny(list, YES) || phraseHas(text, ["ठिक छ", "ठीक छ", "thik cha", "go ahead", "book it", "thik achhi", "ठीक अछि"]);
    const no = hasAny(list, NO) || hasAny(list, CANCEL);
    if (no && !yes) {
      return { action: "listen", say: SAY.restart(en), state: { ...newState(s.lang), turns: s.turns } };
    }
    if (yes && !no) {
      return {
        action: "book", say: "", state: { ...s, stage: "done" },
        booking: { pickup: s.pickup.bookingName, destination: s.destination.bookingName, pickupPhrase: s.pickup.phrase, vehicle: s.vehicle, fare: s.fare }
      };
    }
    s.misses += 1;
    if (s.misses >= MAX_MISSES) return handoff("unclear_confirmation");
    return { action: "confirm", say: SAY.yesNo(en), state: s };
  }

  // stage "trip": find what is still missing.
  if (!s.vehicle) s.vehicle = vehicleIn(text);
  const picked = s.options.length && s.asking ? pickOption(text, s.options) : null;
  if (picked) {
    s[s.asking] = { name: picked.name, bookingName: picked.bookingName, lat: picked.lat, lng: picked.lng, relation: "", phrase: "" };
  }
  const found = picked ? {} : ends(await deps.understand(withoutVehicle(text) || text), s.asking);
  s.options = [];
  for (const end of ["pickup", "destination"]) if (sure(found[end])) s[end] = place(found[end]);
  for (const end of ["pickup", "destination"]) {
    const r = found[end];
    if (!r || sure(r) || lost(r)) continue;
    const opts = options(r);
    if (!opts.length) continue;
    s[end] = null;
    s.asking = end;
    s.options = opts;
    s.misses += 1;
    if (s.misses > MAX_MISSES) return handoff(end + "_unsure");
    return { action: "listen", say: SAY.choose(en, end, opts), state: s };
  }
  if (!s.pickup && !s.destination) {
    s.misses += 1;
    if (s.misses >= MAX_MISSES) return handoff("place_not_understood");
    return { action: "listen", say: SAY.again(en), state: s };
  }
  if (!s.pickup) { s.asking = "pickup"; return { action: "listen", say: SAY.askPickup(en, s.destination), state: s }; }
  if (!s.destination) { s.asking = "destination"; return { action: "listen", say: SAY.askDestination(en, s.pickup), state: s }; }
  if (s.pickup.bookingName === s.destination.bookingName) {
    s.destination = null;
    s.asking = "destination";
    return { action: "listen", say: SAY.same(en), state: s };
  }
  s.vehicle = s.vehicle || "Bike";
  const q = deps.quote(s.vehicle, s.pickup, s.destination);
  if (!q) return handoff("no_quote");
  s.fare = q.fare;
  s.stage = "confirm";
  s.asking = "";
  s.misses = 0;
  return { action: "confirm", say: SAY.confirm(en, s), state: s };
}

/** True when the caller clearly said yes and not no (used before a Gemini Live call may book). */
function saidYes(text) {
  const list = words(text);
  const yes = hasAny(list, YES) || phraseHas(text, ["ठिक छ", "ठीक छ", "thik cha", "go ahead", "book it", "thik achhi", "ठीक अछि"]);
  return yes && !hasAny(list, NO) && !hasAny(list, CANCEL);
}

/** The last words after booking, or the hand-over when the number already has a ride. */
function bookedSay(state, ride) { return SAY.booked(state.lang === "en", state, ride); }
function activeRideSay(state) { return SAY.active(state.lang === "en"); }
function handoffSay(state) { return SAY.handoff(state.lang === "en"); }

module.exports = { handleCallTurn, saidYes, sure, lost, options, bookedSay, activeRideSay, handoffSay, newState, checkState, pickOption, vehicleIn, BOOK_FROM, MAX_MISSES };
