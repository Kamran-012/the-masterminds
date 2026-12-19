"use strict";
/* Phone SMS gateway: an Android phone with a Nepali SIM running "SMS Gateway for Android" (sms-gate.app)
 * in Cloud mode. The phone forwards every text it receives to POST /api/sms/gateway, signed with HMAC,
 * and GoRide sends texts back through the same phone (SMS_PROVIDER=smsgate in lib/sms.js).
 *
 * The phone may be someone's personal phone, so every text it receives (bank codes, friends, family)
 * reaches the webhook. This module decides which texts are for GoRide, and everything else is dropped
 * unread: no body or number is logged, stored or answered. See docs/SMS_BOOKING.md. */

const crypto = require("node:crypto");
const { normalizeNepalPhone } = require("./sms");

const SIGNATURE_TOLERANCE_SECONDS = 300;
// "GR Traffic Chowk bata Koshi Hospital", "goride: ...", "GR-...". The keyword must be its own word.
const KEYWORD = /^\s*(?:goride|go\s+ride|gr)(?=$|[\s:,.\-])[\s:,.\-]*/i;
const CANCEL_WORDS = new Set(["0", "cancel", "radda", "raddha", "rada", "naparne", "pardaina", "chahidaina", "stop", "रद्द"]);
const KEYWORD_HINT = "Suru ma GR lekhnus, jastai: GR Traffic Chowk bata Koshi Hospital bike.";

/** True when X-Signature is HMAC-SHA256(rawBody + X-Timestamp) under the app's signing key, made recently. */
function verifySignature({ rawBody, signature, timestamp, key, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (!key || !signature || !timestamp) return false;
  const ts = Number(timestamp);
  if (!/^\d{9,11}$/.test(String(timestamp)) || Math.abs(nowSeconds - ts) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const supplied = String(signature).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(supplied)) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ""), "utf8");
  const expected = crypto.createHmac("sha256", String(key)).update(Buffer.concat([body, Buffer.from(String(timestamp), "utf8")])).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(supplied, "utf8"), Buffer.from(expected, "utf8"));
}

/** The received text from an sms:received webhook, or null for any other event or shape. */
function readReceived(event) {
  if (!event || typeof event !== "object" || event.event !== "sms:received") return null;
  const p = event.payload;
  if (!p || typeof p !== "object") return null;
  const messageId = String(p.messageId || event.id || "").trim().slice(0, 100);
  if (!messageId) return null;
  return {
    messageId,
    sender: String(p.sender ?? p.phoneNumber ?? ""),
    text: String(p.message ?? p.text ?? ""),
    simNumber: p.simNumber == null ? null : Number(p.simNumber)
  };
}

/** Text after the GoRide keyword, or null when the text doesn't start with it. */
function stripKeyword(text) {
  const s = String(text || "");
  const m = KEYWORD.exec(s);
  return m ? s.slice(m[0].length).trim() : null;
}

function isCancelWord(text) {
  const list = String(text || "").toLowerCase().split(/[\s,.;:!?()]+/).filter(Boolean);
  return list.length === 1 && CANCEL_WORDS.has(list[0]);
}

/**
 * Decide whether one received text is for GoRide.
 * msg: readReceived() output. opts: { simNumber?: number (only this SIM slot), hasActiveRide?(phone) -> boolean }.
 * Returns { handle: true, from, text } or { handle: false, reason }. A reason never contains the text.
 */
async function decide(msg, { simNumber = null, hasActiveRide = async () => false } = {}) {
  if (!msg) return { handle: false, reason: "not_a_text" };
  if (simNumber && msg.simNumber && Number(msg.simNumber) !== Number(simNumber)) return { handle: false, reason: "other_sim" };
  let from;
  try {
    from = normalizeNepalPhone(msg.sender);
  } catch {
    return { handle: false, reason: "not_a_mobile_sender" }; // bank and service senders such as "NABIL"
  }
  const rest = stripKeyword(msg.text);
  if (rest !== null) return { handle: true, from, text: rest || "help" };
  // "0" alone cancels, but only for a number that has a phone ride waiting for a driver.
  if (isCancelWord(msg.text) && await hasActiveRide(from)) return { handle: true, from, text: String(msg.text).trim() };
  return { handle: false, reason: "no_keyword" };
}

/** Reply text for the gateway's number: when GoRide asks the rider to send again, remind them of the keyword. */
function withKeywordHint(action, reply) {
  return ["help", "ask", "handoff"].includes(action) ? `${reply} ${KEYWORD_HINT}` : reply;
}

module.exports = { verifySignature, readReceived, stripKeyword, decide, withKeywordHint, KEYWORD_HINT, SIGNATURE_TOLERANCE_SECONDS };
