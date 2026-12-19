/* Natural-language ride booking parser.
 * Place names are resolved only against GoRide's trusted place index.
 * The parser accepts common English, Hindi and Nepali booking phrasing.
 */
const places = require("./places");

const VEHICLE_WORDS = [
  { vehicle: "Bike", words: ["bike", "motorbike", "motorcycle", "two wheeler", "scooter", "bicycle", "motor cycle"] },
  { vehicle: "Auto / E-rickshaw", words: ["auto", "rickshaw", "e rickshaw", "tuk tuk", "three wheeler", "tempo"] },
  { vehicle: "Car", words: ["car", "taxi", "cab", "four wheeler"] }
];
const PAYMENT_WORDS = [
  { payment: "Cash", words: ["cash", "in hand"] },
  { payment: "Digital", words: ["digital", "online", "wallet", "esewa", "khalti", "qr"] }
];
const INTENTS = [
  { intent: "cancel", words: ["cancel", "cancellation", "abort"] },
  { intent: "status", words: ["status", "where is", "track", "arriving", "eta"] },
  { intent: "fare", words: ["fare", "price", "cost", "how much", "rate"] },
  { intent: "help", words: ["help", "support", "problem", "issue", "refund", "complaint"] },
  { intent: "book", words: ["book", "ride", "pickup", "drop", "going to", "take me", "need a", "want to go", "jana", "jaana", "jana hai", "lagbe", "pugnu", "airport", "go to", "take us"] }
];

function pick(list, text) {
  return list.find(entry => entry.words.some(word => text.includes(word))) || null;
}
function normalizeSpeech(value) {
  return String(value || "").toLowerCase()
    .replace(/[कृ]/g, match => match === "कृ" ? " " : match)
    .replace(/से|बाट/g, " from ")
    .replace(/सम्म|तक/g, " to ")
    .replace(/जाना है|जाना|जानु छ|जानु|लैजानुहोस्|लैजाऊ|ले चलो|ले चल्नुहोस्/g, " go to ")
    .replace(/मुझे|मलाई|हमें|हामीलाई/g, " ")
    .replace(/बुक कर दो|बुक गर्नुहोस्|बुक गरिदिनु|बुक गरिदेऊ|बुक/g, " book ")
    .replace(/गाड़ी|गाडी|कार/g, " car ")
    .replace(/बाइक|मोटरसाइकल|मोटरसाइकल/g, " bike ")
    .replace(/अटो|रिक्शा|ई रिक्शा/g, " auto ")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9+\s]/g, " ").replace(/\s+/g, " ").trim();
}
function cleanPlace(value) {
  return String(value || "")
    .replace(/\b(?:please|kindly|book|ride|a|the|me|my|us|our|to|from|at|near|now|today|tomorrow|morning|evening|by|bike|motorbike|motorcycle|car|taxi|cab|auto|rickshaw|e rickshaw|cash|online|digital|payment|jana|jaana|hai|lagbe|pugnu|go|going|want|take|drop|send|pick|pickup|and|then|please)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
}
function parseBooking(question, index, { now = new Date(), context = null } = {}) {
  const raw = String(question || "").trim();
  const text = normalizeSpeech(raw);
  if (!text) return { intent: "unknown", draft: null, missing: ["question"], reply: "Tell me where you want to go." };

  const intent = pick(INTENTS, text)?.intent || "unknown";
  const vehicle = pick(VEHICLE_WORDS, text)?.vehicle || null;
  const payment = pick(PAYMENT_WORDS, text)?.payment || null;
  let pickupText = null, destinationText = null;
  const patterns = [
    /^(.+?)\s+from\s+(.+?)\s+(?:go to|to)$/,
    /(?:from|pickup at|pick me up at|i am at|im at|starting at)\s+(.+?)\s+(?:to|and drop(?: me)?(?: at)?|drop(?: me)? at)\s+(.+)$/,
    /(?:take|send) me from\s+(.+?)\s+to\s+(.+)$/,
    /^(.+?)\s+to\s+(.+)$/,
    /^(.+?)\s+from\s+(.+?)\s+to\s+(.+)$/
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) {
      if (match.length === 4) { pickupText = match[2]; destinationText = match[3]; }
      else { pickupText = match[1]; destinationText = match[2]; }
      break;
    }
  }
  if (!destinationText) {
    const dest = /(?:take me to|take us to|go to|going to|want to go to|drop me at|drop at|destination is|airport jana|airport jaana|to)\s+(.+)$/.exec(text);
    if (dest) destinationText = dest[1];
  }
  if (!pickupText) {
    const from = /(?:from|pickup at|pick me up at|i am at|im at|starting at)\s+(.+)$/.exec(text);
    if (from && !destinationText) pickupText = from[1];
  }

  const inherited = context && typeof context === "object" ? context : {};
  const pickup = pickupText ? resolve(cleanPlace(pickupText), index) : inherited.pickup || null;
  const destination = destinationText ? resolve(cleanPlace(destinationText), index) : inherited.destination || null;
  const missing = [];
  if (!pickup) missing.push("pickup");
  if (!destination) missing.push("destination");

  const draft = {
    intent: intent === "unknown" && (pickup || destination || inherited.intent === "book") ? "book" : intent,
    pickup: pickup ? { name: pickup.place?.name || pickup.name, lat: pickup.place?.lat ?? pickup.lat, lng: pickup.place?.lng ?? pickup.lng, confidence: pickup.confidence ?? 1 } : null,
    destination: destination ? { name: destination.place?.name || destination.name, lat: destination.place?.lat ?? destination.lat, lng: destination.place?.lng ?? destination.lng, confidence: destination.confidence ?? 1 } : null,
    vehicle: vehicle || inherited.vehicle || "Bike",
    payment: payment || inherited.payment || "Cash",
    requestedAt: now.toISOString()
  };
  const reply = missing.length === 2
    ? "Please tell me the pickup and destination."
    : missing.length
    ? `Sure. What is your ${missing[0]} location?`
    : `I understood: ${draft.vehicle} from ${draft.pickup.name} to ${draft.destination.name}. Please review and confirm.`;
  return { intent: draft.intent, draft, missing, reply };

  function resolve(fragment) {
    const value = String(fragment || "").trim();
    if (!value) return null;
    const direct = places.resolve(value, index);
    if (direct) return direct;
    const words = value.split(" ");
    for (let start = 0; start < words.length; start += 1) {
      const candidate = places.resolve(words.slice(start).join(" "), index);
      if (candidate) return candidate;
    }
    return null;
  }
}
async function replyWithModel(parsed, ask) {
  if (!parsed?.reply) return parsed;
  const text = await ask({
    system: "You are GoRide's booking assistant. Rewrite the given answer in one short friendly sentence. Never invent places, prices or promises.",
    prompt: `Rider said: ${parsed.question || ""}\nDeterministic answer: ${parsed.reply}`
  });
  return text ? { ...parsed, reply: text, replySource: "local_model" } : { ...parsed, replySource: "rules" };
}
module.exports = { VEHICLE_WORDS, PAYMENT_WORDS, INTENTS, normalizeSpeech, parseBooking, replyWithModel };
