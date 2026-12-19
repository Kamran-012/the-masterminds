"use strict";
/* Book a ride by SMS from any phone, no smartphone or internet needed.
 *
 * A rider texts one message the way they would say it ("Rani Mandir pachhadi bata Traffic Chowk bike").
 * The place AI (lib/place-rag.js) finds both ends. When it is sure of both, the ride is booked at once and
 * the reply reads it back with the fare; "0" cancels while no driver has accepted. When it is not sure, the
 * reply asks for one thing and the rider sends the whole request again, so no conversation state is kept
 * between messages. When it cannot find a place, the reply says so and a person can follow up.
 *
 * Replies are short romanized Nepali with English place names, so they fit a basic phone and one or two
 * SMS segments. Everything here is pure: the server passes in understand, book and cancel (docs/SMS_BOOKING.md). */

const pricing = require("../public/ride-pricing");

const BOOK_FROM = 0.8; // both ends at least this sure, and matched, to book without asking
const HANDOFF_BELOW = 0.5; // below this an end is treated as not understood

const VEHICLE_WORDS = [
  ["Car", ["car", "kar", "taxi", "texi", "gadi", "gaadi", "jeep", "कार", "ट्याक्सी", "गाडी"]],
  ["Auto / E-rickshaw", ["auto", "tempo", "rickshaw", "riksa", "e-rickshaw", "erickshaw", "toto", "safa", "अटो", "टेम्पो", "रिक्सा"]],
  ["Bike", ["bike", "baik", "motorbike", "motorcycle", "scooty", "scooter", "बाइक", "मोटरसाइकल"]]
];
const CANCEL_WORDS = new Set(["0", "cancel", "radda", "raddha", "rada", "naparne", "pardaina", "chahidaina", "stop", "रद्द"]);
const HELP_WORDS = new Set(["", "?", "help", "madat", "maddat", "hi", "hello", "namaste", "ride", "goride", "मद्दत", "नमस्ते"]);
const REL_NE = { behind: "pachhadi", front: "agadi", opposite: "samunne", near: "najik", inside: "bhitra", corner: "mod", gate: "gate" };

const HELP_TEXT = "GoRide: Kaha bata kaha jane lekhera pathaunus. Jastai: Traffic Chowk bata Koshi Hospital bike. Bike, auto ya car lekhna saknuhunchha.";

function words(text) {
  return String(text || "").toLowerCase().split(/[\s,.;:!?()]+/).filter(Boolean);
}

/** Vehicle the rider asked for, and the text with that word taken out (the place AI doesn't need it). */
function parseVehicle(text) {
  const list = words(text);
  for (const [vehicle, keys] of VEHICLE_WORDS) {
    const hit = list.find(w => keys.includes(w));
    if (hit) {
      const rest = String(text).replace(new RegExp(`(^|[\\s,.;:!?()])${hit.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}(?=$|[\\s,.;:!?()])`, "i"), "$1").replace(/\s+/g, " ").trim();
      return { vehicle, text: rest, asked: true };
    }
  }
  return { vehicle: "Bike", text: String(text).trim(), asked: false };
}

function sure(r) { return Boolean(r && r.status === "matched" && Number(r.confidence) >= BOOK_FROM && r.bookingName); }
function lost(r) { return !r || r.status === "not_found" || !(Number(r.confidence) >= HANDOFF_BELOW); }

/** The place as the rider would say it back: "Rani Mandir pachhadi". */
function spoken(r) {
  if (!r) return "";
  const rel = r.relation && REL_NE[r.relation.type] ? " " + REL_NE[r.relation.type] : "";
  return (r.name || r.bookingName || "") + rel;
}

function options(r, max = 3) {
  const seen = new Set();
  const out = [];
  for (const c of (r && r.candidates) || []) {
    const label = c.label || c.name;
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
    if (out.length >= max) break;
  }
  return out;
}

function clip(text, max = 300) {
  const s = String(text).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** Split a place AI response into { pickup, destination }, whatever its mode. */
function ends(result) {
  if (!result) return { pickup: null, destination: null };
  if (result.mode === "trip") return { pickup: result.pickup || null, destination: result.destination || null };
  return result.fieldHint === "pickup" ? { pickup: result.place || null, destination: null } : { pickup: null, destination: result.place || null };
}

/**
 * Decide what to do with one SMS, given the place AI's answer.
 * Returns { action: "help" | "cancel" | "book" | "ask" | "handoff", reply, ... }.
 * For "book" the server books and then calls bookedReply() for the final text.
 */
function plan(text, result, vehicleInfo) {
  const { pickup, destination } = ends(result);
  const said = clip(text, 80);
  if (!pickup && !destination) {
    return { action: "handoff", reason: "no_place", reply: clip(`GoRide: "${said}" ma thau bujhina. Najik ko chineko thau (chowk, mandir, school, hospital) lekhera feri pathaunus. Hamro team le pani phone garna sakchha.`) };
  }
  for (const [end, r, label] of [["pickup", pickup, "Kaha bata"], ["destination", destination, "Kaha jane"]]) {
    if (r && lost(r)) {
      return { action: "handoff", reason: `${end}_not_found`, end, reply: clip(`GoRide: "${clip(r.text || said, 50)}" thau bujhina. ${label}, najik ko chineko thau sahit feri pathaunus. Hamro team le pani phone garna sakchha.`) };
    }
  }
  if (!pickup) {
    return { action: "ask", reason: "no_pickup", reply: clip(`GoRide: ${spoken(destination)} jane, kaha bata? Yesari pathaunus: <thau> bata ${destination.name}`) };
  }
  if (!destination) {
    return { action: "ask", reason: "no_destination", reply: clip(`GoRide: ${spoken(pickup)} bata kaha jane? Yesari pathaunus: ${pickup.name} bata <thau>`) };
  }
  for (const [end, r, word] of [["pickup", pickup, "Pickup"], ["destination", destination, "Kaha jane"]]) {
    if (!sure(r)) {
      const opts = options(r);
      const list = opts.map((o, i) => `${i + 1}) ${o}`).join(" ");
      return {
        action: "ask", reason: `${end}_unsure`, end, options: opts,
        reply: clip(`GoRide: ${word} kun thau ho? ${list}. Sahi thau ko naam rakhera pura feri pathaunus.`)
      };
    }
  }
  if (pickup.name === destination.name) {
    return { action: "ask", reason: "same_place", reply: clip(`GoRide: Pickup ra jane thau ${pickup.name} nai bhayo. Kaha jane ho, feri pathaunus.`) };
  }
  return {
    action: "book",
    vehicle: vehicleInfo.vehicle,
    pickup: { bookingName: pickup.bookingName, phrase: pickup.text || "", spoken: spoken(pickup) },
    destination: { bookingName: destination.bookingName, phrase: destination.text || "", spoken: spoken(destination) }
  };
}

function bookedReply(p, ride) {
  const vehicle = p.vehicle === "Auto / E-rickshaw" ? "Auto" : p.vehicle;
  return clip(`GoRide: ${p.pickup.spoken} bata ${p.destination.spoken} samma, ${vehicle} NPR ${Number(ride.fare)}. Ride ID ${ride.rideId || ride.id}. Driver khojdai chhaun, aaune bela SMS aauchha. Radda garna 0 pathaunus.`);
}

/**
 * Handle one inbound SMS.
 * msg: { from, text, messageId }
 * deps: {
 *   understand(text) -> place AI response,
 *   book({ callId, callerPhone, pickup, destination, pickupPhrase, vehicle }) -> { rideId, fare } (throws { status: 409|422 }),
 *   cancel(phone) -> { cancelled: boolean, rideId? },
 *   dryRun?: true -> plan and reply only, nothing booked or cancelled (fare from public/ride-pricing.js)
 * }
 * Returns { action, reply, rideId?, plan }.
 */
async function handleSms(msg, deps) {
  const raw = String(msg.text || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300);
  const list = words(raw);
  if (list.length <= 1 && CANCEL_WORDS.has(list[0] || "")) {
    if (deps.dryRun) return { action: "cancel", reply: "GoRide: Tapai ko ride radda bhayo. (preview)" };
    const out = await deps.cancel(msg.from);
    return {
      action: "cancel", rideId: out.rideId,
      reply: out.cancelled ? `GoRide: Ride ${out.rideId} radda bhayo. Feri chahiye bhane kaha bata kaha jane pathaunus.`
        : "GoRide: Radda garna milne ride bhetiyena. Driver aaisakeko bhaye driver lai phone garnus."
    };
  }
  if (list.length <= 1 && HELP_WORDS.has(list[0] || "")) return { action: "help", reply: HELP_TEXT };

  const vehicleInfo = parseVehicle(raw);
  const result = await deps.understand(vehicleInfo.text || raw);
  const p = plan(raw, result, vehicleInfo);
  if (p.action !== "book") return { ...p, plan: p };
  if (deps.dryRun) {
    const { pickup, destination } = ends(result);
    const q = pricing.quote(p.vehicle, { lat: pickup.lat, lng: pickup.lng }, { lat: destination.lat, lng: destination.lng });
    const fare = q ? q.fare : "?";
    return { action: "book", plan: p, preview: true, reply: bookedReply(p, { fare, rideId: "R-preview" }) };
  }
  try {
    const ride = await deps.book({
      callId: "sms:" + String(msg.messageId || "").slice(0, 120),
      callerPhone: msg.from,
      pickup: p.pickup.bookingName,
      destination: p.destination.bookingName,
      pickupPhrase: p.pickup.phrase,
      vehicle: p.vehicle
    });
    return { action: "book", plan: p, rideId: ride.rideId, duplicate: Boolean(ride.duplicate), reply: bookedReply(p, ride) };
  } catch (error) {
    if (error && error.status === 409) {
      return { action: "ask", reason: "active_ride", plan: p, reply: "GoRide: Tapai ko arko ride chaliraheko chha. Radda garna 0 pathaunus, ani feri book garnus." };
    }
    if (error && error.status === 422) {
      return { action: "handoff", reason: "not_bookable", plan: p, reply: "GoRide: Yo thau book garna milena. Najik ko arko chineko thau lekhera feri pathaunus." };
    }
    throw error;
  }
}

module.exports = { handleSms, plan, parseVehicle, bookedReply, ends, HELP_TEXT, BOOK_FROM };
