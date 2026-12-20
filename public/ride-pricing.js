// Shared by the booking screen and POST /api/rides. The server always
// recalculates the fare from the submitted pins. Road routing is for ETA only.
//
// Fares (lowered 20 Dec 2026): Bike NPR 40 for the first 2 km then NPR 15/km,
// Auto NPR 50 then NPR 18/km, Car NPR 90 then NPR 35/km. Riders found the
// earlier fares (Bike 50 + 20/km) too high. Nepal's draft Digital Mobility
// Service Operation Standards (DoTM, published for comment 20 April 2026) cap
// fares at NPR 25/km for two-wheelers and NPR 55/km for cars, so these sit well
// under the cap. Pathao bike riders report earning NPR 12-14/km after about 20%
// commission (Kathmandu Post, 13 Aug 2026), and as little as NPR 9-10/km by
// November (Asia Daily, 27 Nov 2026), against a running cost of NPR 14-15/km.
// On GoRide drivers buy a pass (public/driver-pass.js) and keep the whole fare,
// so NPR 15/km still pays a bike driver at or above cost and above what they
// net on Pathao, while the rider pays about what Pathao charges or less. The
// NPR 40 bike base matches Yango's entry fare. No official auto/e-rickshaw rate
// exists; autos sit between bike and car. Biratnagar taxis run about NPR 200
// base + NPR 40/km, so cars stay well under that.
//
// Pins give straight-line distance; roads in Biratnagar run about 1.3 times
// longer, so the fare is charged on that estimated road distance.
(() => {
  "use strict";
  const ROAD_FACTOR = 1.3;
  const INCLUDED_KM = 2;
  const tariffs = {
    Bike: { base: 40, rate: 15 },
    Auto: { base: 50, rate: 18 },
    Car: { base: 90, rate: 35 }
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
