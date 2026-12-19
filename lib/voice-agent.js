"use strict";

const crypto = require("node:crypto");
const sms = require("./sms");

const VEHICLES = ["Bike", "Car", "Auto / E-rickshaw"];
const PAYMENTS = ["Cash", "Digital payment"];
const MAX_TURN_CHARS = 1200;

function clean(value, max = 200) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

function secretKey(env = process.env) {
  const secret = String(env.VOICE_BOOKING_WEBHOOK_SECRET || "");
  if (secret.length < 32) throw new Error("VOICE_BOOKING_WEBHOOK_SECRET must contain at least 32 characters.");
  return crypto.createHash("sha256").update(secret).digest();
}

function sealState(state, env = process.env) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secretKey(env), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString("base64url")).join(".");
}

function openState(token, env = process.env) {
  if (!token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("Invalid voice session token.");
  const [iv, tag, encrypted] = parts.map(part => Buffer.from(part, "base64url"));
  if (iv.length !== 12 || tag.length !== 16 || encrypted.length > 8192) throw new Error("Invalid voice session token.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey(env), iv);
  decipher.setAuthTag(tag);
  const state = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8"));
  if (!state || state.version !== 1 || !Number.isFinite(state.expiresAt) || state.expiresAt < Date.now()) {
    throw new Error("Voice session expired. Please start a new call.");
  }
  return state;
}

async function extractTurn({ utterance, state, env = process.env, fetchImpl = globalThis.fetch }) {
  const apiKey = String(env.GEMINI_API_KEY || "");
  if (!apiKey) {
    const error = new Error("Gemini voice assistant is not configured.");
    error.code = "GEMINI_NOT_CONFIGURED";
    throw error;
  }
  const model = String(env.GEMINI_VOICE_MODEL || "gemini-3.5-flash-lite").replace(/[^a-zA-Z0-9._-]/g, "");
  const schema = {
    type: "OBJECT",
    properties: {
      name: { type: "STRING" },
      pickup: { type: "STRING" },
      destination: { type: "STRING" },
      vehicle: { type: "STRING" },
      payment: { type: "STRING" },
      confirmed: { type: "BOOLEAN" },
      cancelled: { type: "BOOLEAN" }
    },
    required: ["name", "pickup", "destination", "vehicle", "payment", "confirmed", "cancelled"]
  };
  const prompt = [
    "तपाईं GoRide को फोन बुकिङ प्रणालीका लागि नेपाली बोलीको transcript बाट विवरण निकाल्ने parser हुनुहुन्छ।",
    "केवल JSON फर्काउनुहोस्। सबै field उपलब्ध नभए खाली string राख्नुहोस्।",
    "अघिल्लो विवरणलाई transcript ले स्पष्ट रूपमा सच्याएको अवस्थामा मात्र परिवर्तन गर्नुहोस्।",
    "कुनै नाम, स्थान, सवारी वा भुक्तानी विधि अनुमान नगर्नुहोस्। transcript मा नभएको विवरण खाली राख्नुहोस्।",
    "vehicle लाई Bike, Car, वा Auto / E-rickshaw मध्ये एउटामा normalize गर्नुहोस्। स्पष्ट नभए खाली राख्नुहोस्।",
    "payment लाई Cash वा Digital payment मध्ये एउटामा normalize गर्नुहोस्। स्पष्ट नभए खाली राख्नुहोस्।",
    "confirmed true केवल अघिल्लो सन्देशमा सबै विवरण सुनाएर पुष्टि मागिएको अवस्थामा caller ले स्पष्ट रूपमा हो/ठीक छ/पक्का भन्यो भने मात्र।",
    "cancelled true केवल caller ले बुकिङ रद्द गर्न स्पष्ट रूपमा भन्यो भने मात्र।",
    "caller ले विवरण सच्याएमा नयाँ विवरण field मा राख्नुहोस् र confirmed false राख्नुहोस्।",
    "हालको विवरण: " + JSON.stringify({
      name: state.name, pickup: state.pickup, destination: state.destination,
      vehicle: state.vehicle, payment: state.payment, awaitingConfirmation: state.awaitingConfirmation
    }),
    "Caller transcript: " + utterance
  ].join("\n");

  const response = await fetchImpl(
    "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
    {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 256,
          responseMimeType: "application/json",
          responseJsonSchema: schema
        }
      }),
      signal: AbortSignal.timeout(15000)
    }
  );
  if (!response.ok) {
    const error = new Error("Gemini could not process this voice turn.");
    error.code = "GEMINI_REQUEST_FAILED";
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  const raw = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
  if (!raw) throw new Error("Gemini returned an empty voice response.");
  return JSON.parse(raw);
}

function nextPrompt(state) {
  if (!state.name) return "नमस्कार! GoRide मा स्वागत छ। कृपया आफ्नो नाम बताइदिनुहोस्।";
  if (!state.pickup) return "धन्यवाद। तपाईंलाई कहाँबाट लिनुपर्ने हो? नजिकको ठाउँ वा चिनिने स्थान बताउनुहोस्।";
  if (!state.destination) return "तपाईं कहाँ जान चाहनुहुन्छ?";
  if (!state.vehicle) return "कुन सवारी चाहिन्छ? बाइक, कार, वा अटो?";
  if (!state.payment) return "भुक्तानी नगदबाट गर्नुहुन्छ कि डिजिटल माध्यमबाट?";
  if (!state.awaitingConfirmation) {
    state.awaitingConfirmation = true;
    return "कृपया विवरण जाँच गर्नुहोस्। नाम: " + state.name + "। पिकअप: " + state.pickup +
      "। गन्तव्य: " + state.destination + "। सवारी: " + state.vehicle +
      "। भुक्तानी: " + state.payment + "। के म यो बुकिङ पक्का गरूँ? हो वा होइन भन्नुहोस्।";
  }
  return "के तपाईंले यी विवरणसहित GoRide बुकिङ पक्का गर्नुभएको हो? हो वा होइन भन्नुहोस्।";
}

async function handleTurn({ callId, callerPhone, callerVerified, utterance, sessionToken, env = process.env, fetchImpl }) {
  const id = clean(callId, 160);
  if (!id) throw new Error("A unique call ID is required.");
  const phone = sms.normalizeNepalPhone(callerPhone);
  const text = clean(utterance, MAX_TURN_CHARS);
  let state = openState(sessionToken, env);
  if (state && (state.callId !== id || state.callerPhone !== phone)) {
    throw new Error("Voice session does not match this call.");
  }
  if (!state) {
    state = {
      version: 1, callId: id, callerPhone: phone, callerVerified: callerVerified === true,
      name: "", pickup: "", destination: "", vehicle: "", payment: "",
      awaitingConfirmation: false, confirmed: false, expiresAt: Date.now() + 15 * 60 * 1000
    };
  } else {
    // Only the authenticated voice provider can upgrade verification status.
    state.callerVerified = state.callerVerified || callerVerified === true;
  }

  let parsed = { confirmed: false, cancelled: false };
  if (text) parsed = await extractTurn({ utterance: text, state, env, fetchImpl });

  const before = JSON.stringify([state.name, state.pickup, state.destination, state.vehicle, state.payment]);
  state.name = clean(parsed.name || state.name, 80);
  state.pickup = clean(parsed.pickup || state.pickup, 200);
  state.destination = clean(parsed.destination || state.destination, 200);
  const vehicle = clean(parsed.vehicle, 40);
  const payment = clean(parsed.payment, 40);
  if (VEHICLES.includes(vehicle)) state.vehicle = vehicle;
  if (PAYMENTS.includes(payment)) state.payment = payment;
  const after = JSON.stringify([state.name, state.pickup, state.destination, state.vehicle, state.payment]);
  if (before !== after) { state.awaitingConfirmation = false; state.confirmed = false; }
  if (state.awaitingConfirmation && parsed.confirmed === true) state.confirmed = true;

  if (parsed.cancelled === true) {
    return { say: "ठीक छ। तपाईंको फोन बुकिङ रद्द गरिएको छ। GoRide प्रयोग गर्नुभएकोमा धन्यवाद।", ended: true };
  }

  const complete = Boolean(state.name && state.pickup && state.destination && state.vehicle && state.payment);
  if (state.awaitingConfirmation && state.confirmed === true && complete) {
    if (!state.callerVerified) {
      state.expiresAt = Date.now() + 15 * 60 * 1000;
      return {
        say: "बुकिङ अघि फोन नम्बरको पुष्टि आवश्यक छ। कृपया सेवा प्रदायकको फोन पुष्टि प्रक्रिया पूरा गर्नुहोस्।",
        sessionToken: sealState(state, env), bookingReady: false, verificationRequired: true
      };
    }
    return {
      say: "धन्यवाद। तपाईंको बुकिङ अनुरोध GoRide मा पठाइँदैछ।",
      bookingReady: true,
      bookingPayload: {
        callId: state.callId, callerPhone: state.callerPhone, callerVerified: true,
        callerName: state.name, pickup: state.pickup, destination: state.destination,
        vehicle: state.vehicle, payment: state.payment
      }
    };
  }

  if (text && state.awaitingConfirmation && state.confirmed !== true && parsed.confirmed !== true && parsed.cancelled !== true && before === after) {
    state.awaitingConfirmation = false;
    state.expiresAt = Date.now() + 15 * 60 * 1000;
    return {
      say: "कुन विवरण सच्याउन चाहनुहुन्छ? नाम, पिकअप स्थान, गन्तव्य, सवारी वा भुक्तानीमध्ये के परिवर्तन गर्ने?",
      sessionToken: sealState(state, env), bookingReady: false
    };
  }

  state.expiresAt = Date.now() + 15 * 60 * 1000;
  return {
    say: nextPrompt(state),
    sessionToken: sealState(state, env),
    bookingReady: false
  };
}

module.exports = { handleTurn, sealState, openState, extractTurn, VEHICLES, PAYMENTS };
