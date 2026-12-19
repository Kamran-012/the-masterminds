const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const routines = require("../lib/rider-routines");

const NPT = 345 * 60000;
const at = (day, hour, minute) => new Date(Date.UTC(2026, 11, day, hour, minute) - NPT); // Nepal time, December 2026
const HATKHOLA = { lat: 26.4501, lng: 87.2641 };
const KOSHI = { lat: 26.4603, lng: 87.2691 };
const OFF = { GORIDE_HOTSPOT_DEMO: "off" };

function trip(day, hour, minute, from = HATKHOLA, to = KOSHI, vehicle = "Auto / E-rickshaw") {
  return { pickup: "My current location", destination: "Koshi Hospital", pickup_lat: from.lat, pickup_lng: from.lng,
    destination_lat: to.lat, destination_lng: to.lng, vehicle, status: "completed", created_at: at(day, hour, minute) };
}
// Mon 14 to Thu 17 Dec 2026, around 08:10.
const MORNINGS = [trip(14, 8, 5), trip(15, 8, 20), trip(16, 8, 10), trip(17, 7, 55)];

test("a trip made on three or more days at about the same time is a routine", () => {
  const found = routines.findRoutines(MORNINGS, { now: at(21, 7, 0) });
  assert.equal(found.length, 1);
  assert.equal(found[0].from.name, "Hatkhola");
  assert.equal(found[0].to.name, "Koshi Hospital");
  assert.equal(found[0].dayType, "weekday");
  assert.equal(found[0].usualTime, "08:10");
  assert.equal(found[0].days, 4);

  // Two days is not yet a routine, nor are trips at very different times.
  assert.equal(routines.findRoutines(MORNINGS.slice(0, 2), { now: at(21, 7, 0) }).length, 0);
  const scattered = [trip(14, 8, 0), trip(15, 13, 0), trip(16, 19, 0)];
  assert.equal(routines.findRoutines(scattered, { now: at(21, 7, 0) }).length, 0);
});

test("the offer comes only shortly before the usual time on the same kind of day", () => {
  const found = routines.findRoutines(MORNINGS, { now: at(21, 7, 0) });
  assert.equal(routines.offerFor(found, { now: at(21, 6, 0) }), null);       // too early
  assert.equal(routines.offerFor(found, { now: at(21, 8, 40) }), null);      // too late
  assert.equal(routines.offerFor(found, { now: at(19, 7, 50) }), null);      // Saturday
  assert.equal(routines.offerFor(found, { now: at(21, 7, 50), recentRide: true }), null); // already booked
  const offer = routines.offerFor(found, { now: at(21, 7, 50) });
  assert.equal(offer.kind, "usual_trip");
  assert.equal(offer.minutesUntilUsual, 20);
  assert.match(offer.message, /usual 08:10 ride from Hatkhola to Koshi Hospital is in about 20 min/);
  assert.equal(offer.booking.vehicle, "Auto / E-rickshaw");
});

test("a driver heading that way or riders going the same way turn it into a shared-ride offer", () => {
  const found = routines.findRoutines(MORNINGS, { now: at(21, 7, 0) });
  const sameWay = { pickup_lat: HATKHOLA.lat + 0.002, pickup_lng: HATKHOLA.lng, destination_lat: KOSHI.lat, destination_lng: KOSHI.lng + 0.003, vehicle: "Auto / E-rickshaw" };
  const elsewhere = { pickup_lat: 26.41, pickup_lng: 87.27, destination_lat: 26.49, destination_lng: 87.28, vehicle: "Car" };
  const riders = routines.offerFor(found, { now: at(21, 7, 50), open: [sameWay, elsewhere] });
  assert.equal(riders.kind, "riders_same_way");
  assert.equal(riders.ridersSameWay, 1);
  assert.match(riders.booking.note, /share/);

  const driverTrip = { destination_lat: KOSHI.lat, destination_lng: KOSHI.lng, driver_lat: HATKHOLA.lat - 0.005, driver_lng: HATKHOLA.lng, vehicle: "Car" };
  const heading = routines.offerFor(found, { now: at(21, 7, 50), heading: [driverTrip] });
  assert.equal(heading.kind, "driver_heading");
  assert.match(heading.message, /heading toward Koshi Hospital/);

  // A bike carries one rider, so it is not a shared-ride chance.
  const bike = routines.offerFor(found, { now: at(21, 7, 50), heading: [{ ...driverTrip, vehicle: "Bike" }] });
  assert.equal(bike.kind, "usual_trip");
});

test("a bike rider's shared offer suggests an auto; their plain reminder keeps the bike", () => {
  const bikeTrips = MORNINGS.map(t => ({ ...t, vehicle: "Bike" }));
  const found = routines.findRoutines(bikeTrips, { now: at(21, 7, 0) });
  assert.equal(routines.offerFor(found, { now: at(21, 7, 50) }).booking.vehicle, "Bike");
  const sameWay = { pickup_lat: HATKHOLA.lat, pickup_lng: HATKHOLA.lng, destination_lat: KOSHI.lat, destination_lng: KOSHI.lng, vehicle: "Auto / E-rickshaw" };
  assert.equal(routines.offerFor(found, { now: at(21, 7, 50), open: [sameWay] }).booking.vehicle, "Auto / E-rickshaw");
});

test("a new rider gets a labelled sample routine, unless sample data is off", () => {
  const sample = routines.riderOffer({ rides: [], now: at(21, 8, 15) }, { env: {} });
  assert.equal(sample.demo, true);
  assert.match(sample.note, /Sample routine/);
  assert.equal(sample.offer.demo, true);
  assert.equal(sample.offer.kind, "driver_heading");
  assert.equal(routines.riderOffer({ rides: [], now: at(21, 8, 15) }, { env: OFF }).offer, null);

  const real = routines.riderOffer({ rides: MORNINGS, now: at(21, 7, 50) }, { env: {} });
  assert.equal(real.demo, false);
  assert.equal(real.offer.routine.to.name, "Koshi Hospital");
});

test("the routine route is for signed-in riders and reads only their own trips", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const block = source.slice(source.indexOf('route("GET", "/api/rider/routine-offer"'));
  assert.match(block.slice(0, 300), /throw new HttpError\(403/);
  assert.match(block.slice(0, 900), /where passenger_phone = \$1/);
});
