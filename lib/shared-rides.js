"use strict";
/* Shared rides (pooling): two riders going the same way share one auto or car.
 * Each pays 30% less than their own fare once the other joins, and the driver
 * earns 1.4 times one fare for the trip. Women-only sharing, offered at night,
 * pairs only women-only riders and asks for a female driver. Pure rules; the
 * server does the pairing in SQL (server.js, POST /api/rides). */

const { distanceKm } = require("../public/ride-pricing");

const SHARE_DISCOUNT = 0.3;
const MAX_PICKUP_GAP_KM = 1;      // straight line between the two pickups
const MAX_DROP_GAP_KM = 1.5;      // and between the two drop-offs
const MAX_WAIT_MIN = 10;          // a rider joins a ride booked in the last 10 minutes
const NIGHT_FROM_HOUR = 19;       // Nepal time; women-only sharing is offered 7 PM to 6 AM
const NIGHT_TO_HOUR = 6;
const NEPAL_OFFSET_MIN = 5 * 60 + 45;

/** Bikes carry one rider, so only autos and cars can be shared. */
function canShare(vehicle) {
  const v = String(vehicle || "").toLowerCase();
  return v.includes("auto") || v.includes("rickshaw") || v.includes("car");
}

function sharedFare(soloFare) {
  return Math.max(1, Math.round(Number(soloFare) * (1 - SHARE_DISCOUNT)));
}

function isNight(date = new Date()) {
  const minutes = (date.getUTCHours() * 60 + date.getUTCMinutes() + NEPAL_OFFSET_MIN) % (24 * 60);
  const hour = Math.floor(minutes / 60);
  return hour >= NIGHT_FROM_HOUR || hour < NIGHT_TO_HOUR;
}

/** Read the rider's sharing choice. Women-only needs sharing and is offered at night only. */
function readChoice(body, vehicle, now = new Date()) {
  const share = Boolean(body?.shareRide) && canShare(vehicle);
  const womenOnly = share && Boolean(body?.womenOnly) && isNight(now);
  return { share, womenOnly };
}

/** Two rides can share when they go the same way at about the same time. */
function samePath(a, b) {
  const pickupGap = distanceKm(a.pickup, b.pickup);
  const dropGap = distanceKm(a.destination, b.destination);
  return pickupGap != null && dropGap != null && pickupGap <= MAX_PICKUP_GAP_KM && dropGap <= MAX_DROP_GAP_KM;
}

module.exports = {
  SHARE_DISCOUNT, MAX_PICKUP_GAP_KM, MAX_DROP_GAP_KM, MAX_WAIT_MIN,
  canShare, sharedFare, isNight, readChoice, samePath
};
