"use strict";
/* A real phone line where the AI picks up by itself.
 *
 * A rider with any phone and no internet calls a GoRide number. The phone company (Twilio, or Telnyx's
 * Twilio-style TeXML) answers and calls POST /api/voice/phone/<provider> on every step of the call. This
 * module answers each step with TwiML: it reads GoRide's words to the caller and listens for the next
 * thing they say (<Gather input="speech">). The conversation itself is lib/call-agent.js, the same one the
 * call desk page and /api/voice/call-turn use, so the place AI, the fare and the "book only on yes" rule
 * are the same everywhere.
 *
 *   ring -> greet -> caller speaks -> call-agent -> read-back -> "हो" -> (SMS code on the keypad) -> book
 *        -> dispatch to drivers + alert the admin (lib/ride-alerts.js) -> "बुक भयो" -> hang up
 *
 * Pure: the server passes in everything that touches the network or the database (deps below), so the
 * whole call can be played in tests without a phone account. The call's state travels sealed (encrypted)
 * in the action URL the provider calls next, so no table is needed and any server instance can answer.
 *
 * Providers are swappable: each one is { verify(request, env), read(params) }. Add another TwiML-style
 * provider by adding an entry to PROVIDERS. */

const crypto = require("node:crypto");

const OTP_SECONDS = 5 * 60;
const OTP_TRIES = 3;
const STEPS = ["start", "talk", "otp"];

/* ---------------------------------------------------------------- providers */

/** Twilio: X-Twilio-Signature = base64(HMAC-SHA1(auth token, full URL + each POST param name+value, sorted)). */
function twilioSignature(authToken, url, params) {
  const data = Object.keys(params).sort().reduce((acc, key) => acc + key + params[key], url);
  return crypto.createHmac("sha1", authToken).update(Buffer.from(data, "utf8")).digest("base64");
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** Telnyx: telnyx-signature-ed25519 = Ed25519 over "<telnyx-timestamp>|<raw body>", checked with the
 * account's public key (Mission Control > Keys & Credentials > Public Key, base64). */
function telnyxVerify(publicKeyBase64, timestamp, rawBody, signatureBase64, now = Date.now()) {
  const raw = Buffer.from(String(publicKeyBase64 || ""), "base64");
  if (raw.length !== 32 || !timestamp || !signatureBase64) return false;
  const age = Math.abs(now / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 300) return false;
  try {
    const key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
    return crypto.verify(null, Buffer.from(String(timestamp) + "|" + rawBody, "utf8"), key, Buffer.from(String(signatureBase64), "base64"));
  } catch {
    return false;
  }
}

function header(headers, name) {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

const PROVIDERS = {
  twilio: {
    configured: env => Boolean(env.TWILIO_AUTH_TOKEN),
    verify: (req, env) => safeEqual(header(req.headers, "x-twilio-signature"), twilioSignature(env.TWILIO_AUTH_TOKEN, req.url, req.params))
  },
  telnyx: {
    configured: env => Boolean(env.TELNYX_PUBLIC_KEY),
    verify: (req, env) => telnyxVerify(env.TELNYX_PUBLIC_KEY, header(req.headers, "telnyx-timestamp"), req.rawBody,
      header(req.headers, "telnyx-signature-ed25519"), req.now)
  }
};

/** The fields GoRide needs from a provider's callback (both send Twilio-style names). */
function readCall(params) {
  return {
    callId: String(params.CallSid || params.CallControlId || params.call_control_id || "").replace(/[^\w:.-]/g, "").slice(0, 100),
    from: String(params.From || params.from || ""),
    speech: String(params.SpeechResult || "").trim().slice(0, 400),
    digits: String(params.Digits || "").replace(/[^0-9]/g, "").slice(0, 12)
  };
}

/* -------------------------------------------------------------------- TwiML */

function xml(text) {
  return String(text ?? "").replace(/[<>&'"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", "\"": "&quot;" }[c]));
}

function voiceSettings(env) {
  return {
    sttLanguage: env.VOICE_STT_LANGUAGE || "ne-NP",
    // No phone TTS voice speaks Nepali yet; a Hindi voice reads Devanagari Nepali clearly. Change it here.
    ttsLanguage: env.VOICE_TTS_LANGUAGE || "hi-IN",
    ttsVoice: env.VOICE_TTS_VOICE === undefined ? "Polly.Aditi" : env.VOICE_TTS_VOICE,
    speechModel: env.VOICE_SPEECH_MODEL || "",
    handoffNumber: env.VOICE_HANDOFF_NUMBER || ""
  };
}

function say(text, v) {
  if (!text) return "";
  const voice = v.ttsVoice ? ` voice="${xml(v.ttsVoice)}"` : "";
  return `<Say language="${xml(v.ttsLanguage)}"${voice}>${xml(text)}</Say>`;
}

function twiml(inner) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
}

function stepUrl(base, step, token) {
  const u = new URL(base);
  u.search = "";
  u.searchParams.set("step", step);
  if (token) u.searchParams.set("s", token);
  return u.toString();
}

/** Speak, then listen for speech. When the caller says nothing, the provider falls through to the
 * <Redirect>, which comes back as an empty turn (the call agent counts it as a miss). */
function listen(text, base, token, v) {
  const action = xml(stepUrl(base, "talk", token));
  const model = v.speechModel ? ` speechModel="${xml(v.speechModel)}" speechTimeout="2"` : ` speechTimeout="auto"`;
  return twiml(`<Gather input="speech" language="${xml(v.sttLanguage)}"${model} timeout="6" action="${action}" method="POST">${say(text, v)}</Gather><Redirect method="POST">${action}</Redirect>`);
}

function keypad(text, base, token, v) {
  const action = xml(stepUrl(base, "otp", token));
  return twiml(`<Gather input="dtmf" numDigits="6" timeout="20" action="${action}" method="POST">${say(text, v)}</Gather><Redirect method="POST">${action}</Redirect>`);
}

function goodbye(text, v) {
  return twiml(say(text, v) + "<Hangup/>");
}

function handOver(text, v) {
  if (!v.handoffNumber) return goodbye(text, v);
  return twiml(say(text, v) + `<Dial>${xml(v.handoffNumber)}</Dial>`);
}

/* --------------------------------------------------------------------- words */

const WORDS = {
  ne: {
    notNepal: "माफ गर्नुहोस्, GoRide मा अहिले नेपालको मोबाइल नम्बरबाट मात्र फोनबाट बुक गर्न मिल्छ। धन्यवाद।",
    otpSent: "तपाईंको नम्बरमा छ अङ्कको कोड SMS गरिएको छ। कृपया फोनको keypad बाट त्यो कोड थिच्नुहोस्।",
    otpAgain: "कोड मिलेन। कृपया SMS मा आएको छ अङ्कको कोड फेरि थिच्नुहोस्।",
    otpFailed: "कोड मिलेन, त्यसैले बुकिङ भएन। कृपया फेरि फोन गर्नुहोस्। धन्यवाद।",
    otpUnavailable: "अहिले पुष्टि कोड पठाउन सकिएन, त्यसैले बुकिङ भएन। कृपया केही बेरपछि फेरि फोन गर्नुहोस्।",
    expired: "समय सकियो। कृपया फेरि फोन गर्नुहोस्। धन्यवाद।",
    trouble: "माफ गर्नुहोस्, अहिले समस्या भयो। कृपया केही बेरपछि फेरि फोन गर्नुहोस्।"
  },
  en: {
    notNepal: "Sorry, GoRide phone booking works only from a Nepali mobile number for now. Thank you.",
    otpSent: "We have sent a six digit code to your number by SMS. Please type it on your phone keypad.",
    otpAgain: "That code did not match. Please type the six digit code from the SMS again.",
    otpFailed: "The code did not match, so nothing was booked. Please call again. Thank you.",
    otpUnavailable: "We could not send the code just now, so nothing was booked. Please call again shortly.",
    expired: "This call timed out. Please call again. Thank you.",
    trouble: "Sorry, something went wrong. Please call again shortly."
  }
};
const words = state => WORDS[state && state.lang === "en" ? "en" : "ne"];

function otpHash(secret, callId, phone, code) {
  return crypto.createHmac("sha256", String(secret)).update(["goride-phone-line", callId, phone, code].join(":")).digest("hex");
}

/* ------------------------------------------------------------------ the call */

/**
 * Answer one webhook from the phone company.
 * request: { provider, url (the exact public URL called, with query), headers, params (form fields), rawBody, now }
 * deps: {
 *   env,                                  // settings, see docs/PHONE_LINE.md
 *   normalizePhone(from) -> "98XXXXXXXX"  // throws for a non-Nepali number
 *   turn(transcript, state, lang) -> out  // lib/call-agent.js handleCallTurn with the place AI
 *   book(out, { callId, callerPhone })    // books and returns { action: "booked" | "handoff", say, rideId }
 *   seal(object) -> token, open(token) -> object   // encrypted state (lib/voice-agent.js)
 *   sendCode(phone, code, callId)         // SMS the one-time code
 *   codeLimited(phone) -> boolean         // too many codes for this number lately
 *   log(event, detail)                    // optional
 * }
 * Returns { status, type, body }.
 */
async function handlePhoneWebhook(request, deps) {
  const env = deps.env || {};
  const provider = PROVIDERS[request.provider];
  const log = deps.log || (() => {});
  const v = voiceSettings(env);
  const reply = body => ({ status: 200, type: "text/xml; charset=utf-8", body });
  if (!provider) return { status: 404, type: "application/json", body: JSON.stringify({ error: "Unknown phone provider." }) };
  if (!provider.configured(env)) return { status: 503, type: "application/json", body: JSON.stringify({ error: "This phone provider is not set up on the server." }) };
  if (!provider.verify(request, env)) return { status: 403, type: "application/json", body: JSON.stringify({ error: "The phone webhook signature did not match." }) };

  const url = new URL(request.url);
  const step = STEPS.includes(url.searchParams.get("step")) ? url.searchParams.get("step") : "start";
  const call = readCall(request.params || {});
  if (!call.callId) return { status: 400, type: "application/json", body: JSON.stringify({ error: "The call has no ID." }) };

  let callerPhone;
  try { callerPhone = deps.normalizePhone(call.from); } catch {
    log("not_nepal", { callId: call.callId });
    return reply(goodbye(WORDS.ne.notNepal + " " + WORDS.en.notNepal, v));
  }

  // The sealed state from the previous step. It must belong to this call and this caller.
  let sealed = null;
  if (step !== "start") {
    try { sealed = deps.open(url.searchParams.get("s")); } catch { sealed = null; }
    if (!sealed || sealed.callId !== call.callId || sealed.callerPhone !== callerPhone) {
      return reply(goodbye(WORDS.ne.expired, v));
    }
  }
  const seal = extra => deps.seal({ version: 1, expiresAt: Date.now() + 15 * 60 * 1000, callId: call.callId, callerPhone, ...extra });
  const lang = env.VOICE_CALL_LANG || "ne";

  try {
    const ctx = { deps, v, seal, log, base: request.url };
    if (step === "otp") return reply(await checkCode(sealed, call, callerPhone, ctx));

    const out = await deps.turn(step === "start" ? "" : call.speech, sealed ? sealed.call : null, lang);
    if (out.action === "listen" || out.action === "confirm") return reply(listen(out.say, request.url, seal({ call: out.state }), v));
    if (out.action === "handoff") {
      log("handoff", { callId: call.callId, reason: out.reason || "unknown" });
      return reply(handOver(out.say, v));
    }
    if (out.action !== "book") return reply(goodbye(out.say, v));

    // The caller said yes. Caller ID can be faked, so check the number with an SMS code unless the
    // team has chosen to trust caller ID for a demo (VOICE_TRUST_CALLER_ID=demo).
    if (env.VOICE_TRUST_CALLER_ID === "demo") return reply(await finish(out, call, callerPhone, ctx));
    return reply(await startCode(out, call, callerPhone, ctx));
  } catch (error) {
    log("error", { callId: call.callId, code: error.code || error.name });
    return reply(goodbye(words(sealed && sealed.call).trouble, v));
  }
}

async function startCode(out, call, callerPhone, { deps, v, seal, log, base }) {
  const w = words(out.state);
  if (await deps.codeLimited(callerPhone)) {
    log("otp_limited", { callId: call.callId });
    return goodbye(w.otpUnavailable, v);
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  try {
    await deps.sendCode(callerPhone, code, call.callId);
  } catch (error) {
    log("otp_not_sent", { callId: call.callId, code: error.code || "SMS_ERROR" });
    return goodbye(w.otpUnavailable, v);
  }
  const pending = { booking: out.booking, hash: otpHash(codeSecret(deps.env), call.callId, callerPhone, code),
    codeExpiresAt: Date.now() + OTP_SECONDS * 1000, tries: 0 };
  return keypad(w.otpSent, base, seal({ call: out.state, pending }), v);
}

// Codes are hashed with a server secret; the sealed state never holds the code itself.
function codeSecret(env) {
  return env.VOICE_BOOKING_WEBHOOK_SECRET || env.TWILIO_AUTH_TOKEN || env.TELNYX_PUBLIC_KEY || "";
}

async function checkCode(sealed, call, callerPhone, ctx) {
  const { deps, v, seal, log, base } = ctx;
  const pending = sealed.pending;
  const w = words(sealed.call);
  if (!pending || !pending.hash) return goodbye(w.expired, v);
  if (Date.now() > pending.codeExpiresAt) return goodbye(w.expired, v);
  const supplied = otpHash(codeSecret(deps.env), call.callId, callerPhone, call.digits);
  if (call.digits.length !== 6 || !safeEqual(supplied, pending.hash)) {
    const tries = pending.tries + 1;
    log("otp_wrong", { callId: call.callId, tries });
    if (tries >= OTP_TRIES) return goodbye(w.otpFailed, v);
    return keypad(w.otpAgain, base, seal({ call: sealed.call, pending: { ...pending, tries } }), v);
  }
  return finish({ action: "book", booking: pending.booking, state: sealed.call }, call, callerPhone, ctx);
}

async function finish(out, call, callerPhone, { deps, v, log }) {
  const result = await deps.book(out, { callId: call.callId, callerPhone });
  log(result.action === "booked" ? "booked" : "handoff", { callId: call.callId, rideId: result.rideId, reason: result.reason });
  return result.action === "booked" ? goodbye(result.say, v) : handOver(result.say, v);
}

module.exports = {
  handlePhoneWebhook, twilioSignature, telnyxVerify, readCall, voiceSettings, PROVIDERS, otpHash, xml
};
