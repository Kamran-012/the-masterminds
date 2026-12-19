#!/usr/bin/env node
"use strict";
/* Play a phone call against lib/phone-line.js with no phone account, no database and no SMS provider.
 * It signs each step like Twilio does, follows the TwiML the way the phone company would, and prints what
 * the caller hears. Booking and SMS are printed instead of done.
 *
 *   node scripts/phone-line-simulate.js "रानी मन्दिर पछाडिबाट ट्राफिक चोक" "हो"
 *   node scripts/phone-line-simulate.js "Bargachhi Chowk to Nobel Medical College" "auto" "yes"
 */
const crypto = require("node:crypto");
const line = require("../lib/phone-line");
const agent = require("../lib/call-agent");
const placeAi = require("../lib/place-ai");
const pricing = require("../public/ride-pricing");
const voiceAgent = require("../lib/voice-agent");
const sms = require("../lib/sms");
const alerts = require("../lib/booking-alerts");

const said = process.argv.slice(2);
if (!said.length) said.push("रानी मन्दिर पछाडिबाट ट्राफिक चोक", "हो");

const env = { TWILIO_AUTH_TOKEN: "simulated", VOICE_BOOKING_WEBHOOK_SECRET: crypto.randomBytes(24).toString("hex"),
  ADMIN_ALERT_PHONES: "9800000000", PHONE_BOOKING_DRIVER_SMS: "on" };
const call = { CallSid: "CA" + crypto.randomBytes(8).toString("hex"), From: "+9779812345678", To: "+15550001111" };
let lastCode = null;

const deps = {
  env,
  normalizePhone: sms.normalizeNepalPhone,
  turn: (transcript, state, lang) => agent.handleCallTurn({ transcript, state, lang }, {
    understand: t => placeAi.understand({ text: t }, { limit: 5, llm: false }),
    quote: (v, a, b) => pricing.quote(v, { lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng })
  }),
  book: async (out, caller) => {
    const ride = { rideId: "R-SIM1", fare: out.booking.fare };
    console.log("\n[GoRide] saved ride", ride.rideId, JSON.stringify({ ...out.booking, ...caller }));
    await alerts.alertPhoneBooking({ rideId: ride.rideId, pickup: out.booking.pickup, destination: out.booking.destination,
      vehicle: out.booking.vehicle, fare: ride.fare, payment: "Cash", callerPhone: caller.callerPhone, callerName: "Phone caller",
      offeredDrivers: ["9800000001"] }, { env, sendSms: async m => console.log("[SMS to " + m.to + "]", m.text), log: console.warn });
    return { action: "booked", ...ride, say: agent.bookedSay(out.state, ride) };
  },
  seal: s => voiceAgent.sealState(s, env),
  open: t => voiceAgent.openState(t, env),
  sendCode: async (phone, code) => { lastCode = code; console.log("[SMS to " + phone + "] GoRide code " + code); },
  codeLimited: async () => false,
  log: () => {}
};

async function post(url, params) {
  const sig = line.twilioSignature(env.TWILIO_AUTH_TOKEN, url, params);
  return line.handlePhoneWebhook({ provider: "twilio", url, headers: { "x-twilio-signature": sig }, params, rawBody: "" }, deps);
}
const spoken = body => [...body.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map(m => m[1]).join(" ");
const next = body => { const m = /<Gather[^>]* action="([^"]+)"/.exec(body); return m ? m[1].replace(/&amp;/g, "&") : null; };

(async () => {
  console.log("☎  " + call.From + " calls GoRide. The AI picks up.\n");
  let res = await post("https://goride.example/api/voice/phone/twilio", call);
  console.log("GoRide:", spoken(res.body));
  for (const text of said) {
    const url = next(res.body);
    if (!url) break;
    console.log("Caller:", text);
    res = await post(url, { ...call, SpeechResult: text });
    console.log("GoRide:", spoken(res.body));
  }
  if (/input="dtmf"/.test(res.body) && lastCode) {
    console.log("Caller types the code on the keypad:", lastCode);
    res = await post(next(res.body), { ...call, Digits: lastCode });
    console.log("GoRide:", spoken(res.body));
  }
  console.log(/<Hangup\/>/.test(res.body) ? "\n(call ends)" : /<Dial>/.test(res.body) ? "\n(call goes to a person)" : "\n(still listening)");
})().catch(error => { console.error(error); process.exit(1); });
