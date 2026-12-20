// Shared by the booking screen and POST /api/rides. The server always
// recalculates the fare from the submitted pins. Road routing is for ETA only.
//
// Fares (Dec 2026), set against Nepal's draft Digital Mobility Service Operation
// Standards (DoTM, published for comment 20 April 2026): at most NPR 25/km for
// two-wheelers and NPR 55/km for cars, a minimum charge covering the first 2 km
// (NPR 50 bike, NPR 110 car). Bike riders report earning NPR 12-14/km against a
// running cost of NPR 14-15/km (Kathmandu Post, 13 Aug 2026), so GoRide pays
// above cost and stays under the cap. No official auto/e-rickshaw rate exists;
// autos sit between bike and car. Drivers buy a pass (public/driver-pass.js) and
// keep the whole fare, so there is no per-trip commission.
//
// Pins give straight-line distance; roads in Biratnagar run about 1.3 times
// longer, so the fare is charged on that estimated road distance.
(() => {
  "use strict";
  const ROAD_FACTOR = 1.3;
  const INCLUDED_KM = 2;
  const tariffs = {
    Bike: { base: 50, rate: 20 },
    Auto: { base: 60, rate: 22 },
    Car: { base: 110, rate: 45 }
  };
  // Pass model: GoRide earns from driver passes, not from each trip.
  const COMMISSION_RATE = 0;

  function isPin(point) {
    return Boolean(point && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
      Number.isFinite(point.lng) && Math.abs(point.lng) <= 180);
  }

  function distanceKm(from, to) {
    if (!isPin(from) || !isPin(to)) return null;
    const radians = degrees => degrees * Math.PI / 180;
    const h = Math.sin(radians(to.lat - from.lat) / 2) ** 2 +
      Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) *
      Math.sin(radians(to.lng - from.lng) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
  }

  function quote(vehicle, from, to) {
    const key = vehicle === "Auto / E-rickshaw" ? "Auto" : vehicle;
    if (!Object.hasOwn(tariffs, key)) return null;
    const km = distanceKm(from, to);
    if (!km) return null;
    const { base, rate } = tariffs[key];
    const roadKm = km * ROAD_FACTOR;
    return { base, rate, km, roadKm, includedKm: INCLUDED_KM, fare: Math.round(base + rate * Math.max(0, roadKm - INCLUDED_KM)) };
  }

  function splitFare(fare) {
    const commission = Math.round(fare * COMMISSION_RATE);
    return { commission, earning: fare - commission };
  }

  const pricing = { isPin, distanceKm, quote, splitFare, tariffs, ROAD_FACTOR, INCLUDED_KM, COMMISSION_RATE };
  if (typeof module === "object" && module.exports) module.exports = pricing;
  else window.GoRidePricing = pricing;
})();
