"use strict";
/* Tell the admin, and the drivers who got the offer, about a ride that came in by phone.
 *
 * The rider booked with a plain phone call or SMS, so nobody at GoRide was looking at a screen. After the
 * ride is saved and offered to drivers (server.js createPhoneBooking), this sends:
 *   - the admin: an SMS to each number in ADMIN_ALERT_PHONES, and/or a chat message to
 *     ADMIN_ALERT_WEBHOOK_URL (a Slack or Discord incoming webhook), with the ride's details;
 *   - each driver who was just offered the ride: an SMS with pickup, drop-off, vehicle and fare, when
 *     PHONE_BOOKING_DRIVER_SMS=on. The offer is in the driver app as always; the SMS is for a driver whose
 *     data is weak. The rider's number is never in it: a driver sees it only after accepting.
 *
 * Every alert is best effort. A failed alert never undoes or delays the booking, and nothing here throws. */

function maskPhone(phone) {
  const p = String(phone || "");
  return p.length >= 4 ? p.slice(0, 2) + "XXXX" + p.slice(-4) : "unknown";
}

function list(value) {
  return String(value || "").split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
}

function adminText(ride) {
  return [
    "GoRide phone booking " + ride.rideId + ":",
    ride.pickup + " to " + ride.destination + ",",
    ride.vehicle + ", NPR " + ride.fare + ", " + (ride.payment || "Cash") + ".",
    "Caller " + (ride.callerName && ride.callerName !== "Phone caller" ? ride.callerName + " " : "") + ride.callerPhone + ".",
    ride.offeredTo ? "Offered to " + ride.offeredTo + " driver" + (ride.offeredTo === 1 ? "" : "s") + "." : "No driver free yet, still searching."
  ].join(" ");
}

function driverText(ride) {
  return "GoRide phone ride " + ride.rideId + ": " + ride.pickup + " to " + ride.destination + ", " + ride.vehicle +
    ", NPR " + ride.fare + " cash. Open GoRide to accept before the offer runs out.";
}

/** Text to the driver who accepted a phone or SMS booking: the rider's number to call, and the trip. */
function driverAcceptedText(ride) {
  return "GoRide: You accepted ride " + ride.id + ". Rider: " + (ride.voice_passenger_name || "Customer") +
    ", call " + ride.passenger_phone + ". Pickup: " + ride.pickup + ". Drop-off: " + ride.destination +
    ". Fare NPR " + ride.fare + " cash.";
}

/** Only https webhooks on known chat hosts, so a mistyped setting can't post ride details anywhere else. */
function webhookAllowed(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && ["hooks.slack.com", "discord.com", "discordapp.com"].includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * ride: { rideId, pickup, destination, vehicle, fare, payment, callerPhone, callerName, offeredDrivers: [phones] }
 * deps: { env, sendSms({ to, text, idempotencyKey }), fetchImpl, log }
 * Returns a summary of what was sent, for logs and tests.
 */
async function alertPhoneBooking(ride, deps) {
  const env = deps.env || process.env;
  const log = deps.log || ((...args) => console.warn(...args));
  const drivers = Array.isArray(ride.offeredDrivers) ? ride.offeredDrivers : [];
  const details = { ...ride, offeredTo: drivers.length };
  const sent = { adminSms: 0, adminWebhook: false, driverSms: 0, failed: 0 };
  const jobs = [];

  for (const phone of list(env.ADMIN_ALERT_PHONES)) {
    jobs.push(deps.sendSms({ to: phone, text: adminText(details), idempotencyKey: "admin-phone-ride:" + ride.rideId + ":" + phone })
      .then(() => { sent.adminSms += 1; })
      .catch(error => { sent.failed += 1; log("[booking-alerts] admin SMS not sent:", error.code || "SMS_ERROR"); }));
  }

  const hook = env.ADMIN_ALERT_WEBHOOK_URL;
  if (hook) {
    if (!webhookAllowed(hook)) {
      log("[booking-alerts] ADMIN_ALERT_WEBHOOK_URL must be an https Slack or Discord webhook; skipped.");
    } else {
      // Chat apps are outside GoRide, so the rider's number is masked there.
      const text = adminText({ ...details, callerPhone: maskPhone(ride.callerPhone) });
      const fetchImpl = deps.fetchImpl || globalThis.fetch;
      jobs.push(Promise.resolve().then(() => fetchImpl(hook, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(5000)
      })).then(res => {
        if (res && res.ok === false) throw Object.assign(new Error("webhook " + res.status), { code: "WEBHOOK_" + res.status });
        sent.adminWebhook = true;
      }).catch(error => { sent.failed += 1; log("[booking-alerts] admin webhook not sent:", error.code || error.name || "WEBHOOK_ERROR"); }));
    }
  }

  if (String(env.PHONE_BOOKING_DRIVER_SMS || "").toLowerCase() === "on") {
    for (const phone of drivers) {
      jobs.push(deps.sendSms({ to: phone, text: driverText(ride), idempotencyKey: "driver-phone-ride:" + ride.rideId + ":" + phone })
        .then(() => { sent.driverSms += 1; })
        .catch(error => { sent.failed += 1; log("[booking-alerts] driver SMS not sent:", error.code || "SMS_ERROR"); }));
    }
  }

  await Promise.all(jobs);
  return sent;
}

/** A short note to the admin (SMS and/or chat webhook), e.g. a call recording that couldn't be booked.
 * maskedText goes to the chat webhook, which is outside GoRide. Never throws. */
async function alertAdmin({ text, maskedText, key }, deps) {
  const env = deps.env || process.env;
  const log = deps.log || ((...args) => console.warn(...args));
  const jobs = list(env.ADMIN_ALERT_PHONES).map(phone =>
    deps.sendSms({ to: phone, text: text.slice(0, 900), idempotencyKey: "admin-note:" + key + ":" + phone })
      .catch(error => log("[booking-alerts] admin SMS not sent:", error.code || "SMS_ERROR")));
  const hook = env.ADMIN_ALERT_WEBHOOK_URL;
  if (hook && webhookAllowed(hook)) {
    const fetchImpl = deps.fetchImpl || globalThis.fetch;
    const t = maskedText || text;
    jobs.push(Promise.resolve().then(() => fetchImpl(hook, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: t, content: t }), signal: AbortSignal.timeout(5000) }))
      .catch(error => log("[booking-alerts] admin webhook not sent:", error.code || error.name || "WEBHOOK_ERROR")));
  }
  await Promise.all(jobs);
}

module.exports = { alertPhoneBooking, alertAdmin, adminText, driverText, driverAcceptedText, maskPhone, webhookAllowed };
