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
const STATUS_WORDS = new Set(["status"]);
const HELP_WORDS = new Set(["", "?", "help", "madat", "maddat", "hi", "hello", "namaste", "ride", "goride", "मद्दत", "नमस्ते"]);
const REL_NE = { behind: "pachhadi", front: "agadi", opposite: "samunne", near: "najik", inside: "bhitra", corner: "mod", gate: "gate" };

const HELP_TEXT = "GoRide: Kaha bata kaha jane lekhera pathaunus. Jastai: Traffic Chowk bata Koshi Hospital bike. Bike, auto ya car lekhna saknuhunchha. Ride status janna STATUS pathaunus.";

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

function statusReply(ride) {
  if (!ride) return "GoRide: Aile kunai active ride chhaina.";
  const id = ride.rideId || ride.id;
  if (!ride.driverPhone) return clip(`GoRide: Ride ${id} status: ${ride.status}. Driver khojdai chhaun.`);
  return clip(`GoRide: Ride ${id} status: ${ride.status}. Driver: ${ride.driverName || "your driver"}, ${ride.driverPhone}. Plate: ${ride.plate || "n/a"}.`);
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
 *   status(phone) -> { rideId, status, driverName?, driverPhone?, plate? } | null,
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
  if (list.length === 1 && STATUS_WORDS.has(list[0])) {
    const ride = deps.status ? await deps.status(msg.from) : null;
    return { action: "status", rideId: ride ? (ride.rideId || ride.id) : null, reply: statusReply(ride) };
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

/* --------------------------- SMS-only driver mode --------------------------- */

const DRIVER_ON_TEXT = "GoRide: SMS mode ON. Ride offer aaye SMS aauchha. Accept garna 1, skip garna 2 pathaunus.";
const DRIVER_ON_NO_LOCATION_TEXT = "GoRide: SMS mode ON. Tapai ko location 30 minute bhanda purano chha. Ek patak app kholera location pathaunus, ani offer SMS aauchha.";
const DRIVER_OFF_TEXT = "GoRide: SMS mode OFF. App bata offer aauuchha.";
const DRIVER_OFFLINE_TEXT = "GoRide: Tapai offline bhayo. Naya offer aaudaina. Feri online huna app khollus.";
const DRIVER_NO_OFFER_TEXT = "GoRide: Aile kunai ride offer chhaina. Naya offer aaye SMS aauchha.";
const DRIVER_NEEDS_APPROVAL_TEXT = "GoRide: SMS mode use garna driver application approved hunu parchha.";
const DRIVER_HELP_TEXT = "GoRide driver: Offer accept garna 1, skip garna 2 pathaunus. SMS ON / SMS OFF le SMS offer on-off hunchha. OFFLINE le naya offer rokchha.";

/** Driver replies: 1 (accept), 2 (skip), optional ride ID, SMS ON / SMS OFF, OFFLINE. */
function parseDriverCommand(text) {
  const raw = String(text || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  if (/^sms\s+on$/i.test(raw)) return { type: "mode", enabled: true };
  if (/^sms\s+off$/i.test(raw)) return { type: "mode", enabled: false };
  if (/^(offline|band)$/i.test(raw)) return { type: "offline" };
  const reply = raw.match(/^([12])(?:\s+([A-Za-z0-9_-]{3,40}))?$/);
  if (reply) return { type: "offer", action: reply[1] === "1" ? "accept" : "decline", rideId: reply[2] || null };
  return null;
}

/** Short offer text for a driver in SMS mode. */
function offerText(ride) {
  const vehicle = ride.vehicle === "Auto / E-rickshaw" ? "Auto" : ride.vehicle;
  const id = ride.id || ride.rideId;
  return clip(`GoRide: ${ride.pickup} bata ${ride.destination}, ${vehicle}, NPR ${Number(ride.fare)}. Reply 1 to accept, 2 to skip. Offer ${id}.`);
}

function driverAcceptedReply(ride) {
  const name = ride.passenger_name || "Passenger";
  const phone = ride.passenger_phone ? `, ${ride.passenger_phone}` : "";
  const id = ride.id || ride.rideId;
  return clip(`GoRide: Ride ${id} accepted. Pickup: ${ride.pickup}. Drop: ${ride.destination}. Passenger: ${name}${phone}. Fare NPR ${Number(ride.fare)}.`);
}

function driverDeclinedReply(rideId) {
  return clip(`GoRide: Offer ${rideId} skip bhayo. Naya offer aaye SMS aauchha.`);
}

/**
 * Handle one SMS from an approved driver.
 * deps: {
 *   setMode({ phone, smsMode }) -> { blocked? },
 *   setOffline(phone) -> void,
 *   latestOffer(phone) -> rideId | null,
 *   acceptOffer({ phone, rideId }) -> ride,
 *   declineOffer({ phone, rideId }) -> { declined: true }
 * }
 */
async function handleDriverSms(msg, deps) {
  const raw = String(msg.text || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  const command = parseDriverCommand(raw);
  if (!command) return { action: "help", reply: DRIVER_HELP_TEXT };
  if (command.type === "mode") {
    const out = await deps.setMode({ phone: msg.from, smsMode: command.enabled });
    if (out && out.blocked) return { action: "blocked", reply: DRIVER_NEEDS_APPROVAL_TEXT };
    if (command.enabled && out && out.noLocation) return { action: "mode", smsMode: true, reply: DRIVER_ON_NO_LOCATION_TEXT };
    return { action: "mode", smsMode: command.enabled, reply: command.enabled ? DRIVER_ON_TEXT : DRIVER_OFF_TEXT };
  }
  if (command.type === "offline") {
    await deps.setOffline(msg.from);
    return { action: "offline", reply: DRIVER_OFFLINE_TEXT };
  }
  let rideId = command.rideId;
  if (!rideId) {
    rideId = await deps.latestOffer(msg.from);
    if (!rideId) return { action: "ask", reason: "no_offer", reply: DRIVER_NO_OFFER_TEXT };
  }
  try {
    if (command.action === "accept") {
      const ride = await deps.acceptOffer({ phone: msg.from, rideId });
      return { action: "accept", rideId, reply: driverAcceptedReply(ride) };
    }
    await deps.declineOffer({ phone: msg.from, rideId });
    return { action: "decline", rideId, reply: driverDeclinedReply(rideId) };
  } catch (error) {
    // Only expected 4xx messages go to the driver; other errors may contain internal details.
    const known = error && Number(error.status) >= 400 && Number(error.status) < 500 && error.message;
    return { action: "ask", reason: "offer_error", rideId, reply: clip("GoRide: " + (known ? error.message : "Yo offer aile milena. Naya offer aaye SMS aauchha.")) };
  }
}

module.exports = {
  handleSms, plan, parseVehicle, bookedReply, statusReply, ends, HELP_TEXT, BOOK_FROM,
  parseDriverCommand, handleDriverSms, offerText, driverAcceptedReply, driverDeclinedReply,
  DRIVER_HELP_TEXT, DRIVER_ON_TEXT, DRIVER_ON_NO_LOCATION_TEXT, DRIVER_OFF_TEXT
};
