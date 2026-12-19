"use strict";

const crypto = require("node:crypto");

const KUSHA_SEND_URL = "https://kushasms.com/sms/v4/send-user";
// SMS Gateway for Android (sms-gate.app) in Cloud mode: texts go out from the phone's own SIM.
const SMSGATE_SEND_URL = "https://api.sms-gate.app/3rdparty/v1/messages";
const DEFAULT_TIMEOUT_MS = 10000;

function normalizeNepalPhone(value) {
  const digits = String(value ?? "").replace(/[^0-9]/g, "");
  const local = digits.startsWith("977") && digits.length === 13 ? digits.slice(3) : digits;
  if (!/^9[0-9]{9}$/.test(local)) {
    const error = new Error("Enter a valid 10-digit Nepali mobile number.");
    error.code = "INVALID_PHONE";
    throw error;
  }
  return local;
}

function createOtp() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

function getSmsConfig(env = process.env) {
  const provider = String(env.SMS_PROVIDER || "disabled").toLowerCase();
  if (provider === "mock" && !["test", "development"].includes(env.NODE_ENV)) {
    const error = new Error("Mock SMS requires an explicit test or development environment.");
    error.code = "MOCK_SMS_IN_PRODUCTION";
    throw error;
  }
  if (!["mock", "kusha", "smsgate", "disabled"].includes(provider)) {
    throw new Error("SMS_PROVIDER must be mock, kusha, smsgate, or disabled.");
  }
  const sim = Number(env.SMSGATE_SIM_NUMBER);
  return {
    provider,
    token: env.KUSHA_SMS_API_TOKEN || "",
    smsgate: {
      username: env.SMSGATE_USERNAME || "",
      password: env.SMSGATE_PASSWORD || "",
      simNumber: Number.isInteger(sim) && sim >= 1 && sim <= 3 ? sim : null
    },
    timeoutMs: Math.max(1000, Math.min(Number(env.SMS_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS, 30000))
  };
}

async function sendSms({ to, text, idempotencyKey, env = process.env, fetchImpl = globalThis.fetch }) {
  const phone = normalizeNepalPhone(to);
  const message = String(text ?? "").trim();
  if (!message || message.length > 1000) {
    const error = new Error("SMS text must contain between 1 and 1000 characters.");
    error.code = "INVALID_MESSAGE";
    throw error;
  }

  const config = getSmsConfig(env);
  if (config.provider === "disabled") {
    const error = new Error("SMS delivery is disabled.");
    error.code = "SMS_DISABLED";
    throw error;
  }
  if (config.provider === "mock") {
    return { provider: "mock", status: "simulated", to: phone };
  }

  if (config.provider === "smsgate") {
    return sendViaSmsGate({ phone, message, idempotencyKey, config, fetchImpl });
  }

  if (!config.token) {
    const error = new Error("Kusha SMS is selected but KUSHA_SMS_API_TOKEN is not configured.");
    error.code = "SMS_NOT_CONFIGURED";
    throw error;
  }
  if (typeof fetchImpl !== "function") throw new Error("This Node.js runtime does not support fetch.");

  const headers = {
    "auth-token": config.token,
    "content-type": "application/json"
  };
  if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 180);

  let response;
  try {
    response = await fetchImpl(KUSHA_SEND_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ to: [phone], text: [message] }),
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch (cause) {
    const error = new Error("Kusha SMS request failed before a response was received.");
    error.code = "SMS_PROVIDER_UNAVAILABLE";
    error.cause = cause;
    throw error;
  }

  // A provider may return a syntactically valid success envelope with a
  // failing HTTP status. Never treat a non-2xx response as accepted delivery.
  if (response.ok === false) {
    const error = new Error("Kusha SMS returned an unsuccessful HTTP status.");
    error.code = "SMS_PROVIDER_HTTP_ERROR";
    error.status = Number(response.status) || 0;
    throw error;
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    const error = new Error("Kusha SMS returned an unreadable response.");
    error.code = "SMS_PROVIDER_BAD_RESPONSE";
    throw error;
  }

  // Kusha's API uses HTTP 200 for application errors; inspect its JSON envelope.
  const result = payload?.responses?.[0];
  const valid = result?.data?.valid || [];
  const invalid = result?.data?.invalid || [];
  if (payload?.error === true || payload?.errors?.length || result?.error === true || valid.length !== 1 || invalid.length) {
    const error = new Error("Kusha SMS did not accept the message.");
    error.code = "SMS_PROVIDER_REJECTED";
    throw error;
  }

  return {
    provider: "kusha",
    status: valid[0].status || "queued",
    messageId: String(valid[0].id || ""),
    to: phone,
    credits: Number(valid[0].credit || 0)
  };
}

/** Sends through the Android phone gateway. Credentials go only in the Basic auth header. */
async function sendViaSmsGate({ phone, message, idempotencyKey, config, fetchImpl }) {
  const { username, password, simNumber } = config.smsgate;
  if (!username || !password) {
    const error = new Error("The phone SMS gateway is selected but SMSGATE_USERNAME or SMSGATE_PASSWORD is not configured.");
    error.code = "SMS_NOT_CONFIGURED";
    throw error;
  }
  if (typeof fetchImpl !== "function") throw new Error("This Node.js runtime does not support fetch.");
  const body = { textMessage: { text: message }, phoneNumbers: ["+977" + phone] };
  // The gateway treats a repeated id as the same message, so retries don't text twice.
  if (idempotencyKey) body.id = crypto.createHash("sha256").update(String(idempotencyKey)).digest("hex").slice(0, 32);
  if (simNumber) body.simNumber = simNumber;

  let response;
  try {
    response = await fetchImpl(SMSGATE_SEND_URL, {
      method: "POST",
      headers: {
        authorization: "Basic " + Buffer.from(username + ":" + password, "utf8").toString("base64"),
        "content-type": "application/json"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch (cause) {
    const error = new Error("The phone SMS gateway request failed before a response was received.");
    error.code = "SMS_PROVIDER_UNAVAILABLE";
    error.cause = cause;
    throw error;
  }
  if (response.ok === false) {
    const error = new Error("The phone SMS gateway returned an unsuccessful HTTP status.");
    error.code = "SMS_PROVIDER_HTTP_ERROR";
    error.status = Number(response.status) || 0;
    throw error;
  }
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  // Accepted means queued on the phone, not delivered: the phone sends it when it is online.
  return { provider: "smsgate", status: String(payload?.state || "queued").toLowerCase(), messageId: String(payload?.id || body.id || ""), to: phone };
}

async function sendOtp({ to, code, purpose = "GoRide verification", idempotencyKey, env = process.env, fetchImpl }) {
  if (!/^\d{6}$/.test(String(code ?? ""))) {
    const error = new Error("OTP must be a six-digit code.");
    error.code = "INVALID_OTP";
    throw error;
  }
  const text = `GoRide ${purpose}: ${code}. It expires in 5 minutes. Do not share this code.`;
  return sendSms({ to, text, idempotencyKey, env, fetchImpl });
}

module.exports = { normalizeNepalPhone, createOtp, getSmsConfig, sendSms, sendOtp };
