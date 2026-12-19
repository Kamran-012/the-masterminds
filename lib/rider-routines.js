"use strict";
/* Rider routines and shared-ride offers.
 *
 * Finds trips a rider makes regularly (same start, same end, same kind of day,
 * about the same time) from their own GoRide history. Shortly before the usual
 * time it offers a ride for that trip, saying whether a driver is already heading
 * that way and whether other riders are waiting to go the same way, so the
 * rider can book a ride they are happy to share.
 *
 * Only the rider's own trips are used to find their routines. Other riders and
 * drivers appear only as counts and area names. Booking still goes through the
 * normal booking form; drivers then see the matching requests grouped in their
 * pooling panel (lib/driver-rag.js findPools). */

const rag = require("./driver-rag");
const { LOCAL_CONTEXT, DESTINATIONS } = require("./driver-rag-demo");
const matching = require("./matching");

const ROUTINE = {
  lookbackDays: 56,
  minTrips: 3,          // a routine needs at least three trips...
  minDays: 3,           // ...on three different days
  windowMin: 45,        // trips this close in time of day count as the same routine
  sameSpotKm: 0.6,      // pickups or drops this close count as the same spot
  leadMin: 40,          // offer from 40 minutes before the usual time...
  lateMin: 10,          // ...until 10 minutes after it
  sameWayPickupKm: 1,
  sameWayDropKm: 1.5,
  headingKm: 2.5,       // a driver this close to the rider's pickup, on a trip ending near the rider's drop
  nearbyDriverKm: 2
};

const finite = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const point = (lat, lng) => ({ lat: Number(lat), lng: Number(lng) });
const km = (a, b) => matching.haversine(a.lat, a.lng, b.lat, b.lng);
const minuteOfDay = date => Math.round(rag.nepalTime(date).hour * 60);
const clock = minutes => `${String(Math.floor((((minutes % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String(((minutes % 60) + 60) % 60).padStart(2, "0")}`;
const minuteGap = (a, b) => { const d = Math.abs(a - b) % 1440; return Math.min(d, 1440 - d); };

/** A place for one end of a trip: the named area if it is in one, else the pin itself. */
function spot(lat, lng, text) {
  if (!finite(lat) || !finite(lng)) {
    const zone = rag.assignZone(null, null, text);
    return zone ? { ...point(rag.ZONES[zone].lat, rag.ZONES[zone].lng), area: zone, name: rag.ZONES[zone].name } : null;
  }
  const zone = rag.assignZone(lat, lng, text);
  const here = point(lat, lng);
  const area = zone && km(here, rag.ZONES[zone]) <= 0.8 ? zone : null;
  const label = String(text || "").trim();
  const name = area ? rag.ZONES[area].name : /current location|pin|dropped/i.test(label) || !label ? "Your usual spot" : label.slice(0, 60);
  return { ...here, area, name };
}

/** Regular trips in one rider's history: [{ id, from, to, dayType, usualTime, trips, days, vehicle }]. */
function findRoutines(rides, { now = new Date() } = {}) {
  const nowMs = new Date(now).getTime();
  const trips = [];
  for (const ride of rides || []) {
    const at = new Date(ride.created_at).getTime();
    if (!Number.isFinite(at) || at > nowMs || nowMs - at > ROUTINE.lookbackDays * 86400000) continue;
    const from = spot(ride.pickup_lat, ride.pickup_lng, ride.pickup);
    const to = spot(ride.destination_lat, ride.destination_lng, ride.destination);
    if (!from || !to || km(from, to) < 0.5) continue;
    const t = rag.nepalTime(at);
    trips.push({ from, to, dayType: t.dayType, day: t.dayKey, minute: minuteOfDay(at), vehicle: ride.vehicle });
  }

  // Group trips that share a start, an end and a kind of day, then split each group by time of day.
  const groups = [];
  for (const trip of trips) {
    const group = groups.find(g => g.dayType === trip.dayType && km(g.from, trip.from) <= ROUTINE.sameSpotKm && km(g.to, trip.to) <= ROUTINE.sameSpotKm);
    if (group) group.trips.push(trip);
    else groups.push({ dayType: trip.dayType, from: trip.from, to: trip.to, trips: [trip] });
  }
  const routines = [];
  for (const group of groups) {
    const sorted = group.trips.slice().sort((a, b) => a.minute - b.minute);
    const used = new Set();
    for (const seed of sorted) {
      if (used.has(seed)) continue;
      const cluster = sorted.filter(t => !used.has(t) && minuteGap(t.minute, seed.minute) <= ROUTINE.windowMin);
      const days = new Set(cluster.map(t => t.day));
      if (cluster.length < ROUTINE.minTrips || days.size < ROUTINE.minDays) continue;
      cluster.forEach(t => used.add(t));
      const minutes = cluster.map(t => t.minute).sort((a, b) => a - b);
      const usual = minutes[Math.floor(minutes.length / 2)];
      const vehicles = new Map();
      for (const t of cluster) vehicles.set(t.vehicle, (vehicles.get(t.vehicle) || 0) + 1);
      const vehicle = [...vehicles.entries()].sort((a, b) => b[1] - a[1])[0][0] || "Auto / E-rickshaw";
      routines.push({
        id: `${group.dayType}-${usual}-${Math.round(group.from.lat * 1e3)}-${Math.round(group.to.lat * 1e3)}`,
        from: { name: group.from.name, lat: group.from.lat, lng: group.from.lng },
        to: { name: group.to.name, lat: group.to.lat, lng: group.to.lng },
        dayType: group.dayType,
        usualMinute: usual,
        usualTime: clock(usual),
        trips: cluster.length,
        days: days.size,
        vehicle
      });
    }
  }
  return routines.sort((a, b) => b.trips - a.trips);
}

/**
 * The offer to show now, if a routine is due.
 * others: { open (waiting requests by other riders), heading (other riders' trips with a driver: { pickup/destination coords, driver_lat, driver_lng, vehicle }), drivers (available driver positions) }
 * recentRide: true when the rider already booked in the last hour.
 */
function offerFor(routines, { now = new Date(), open = [], heading = [], drivers = [], recentRide = false } = {}) {
  if (recentRide) return null;
  const t = rag.nepalTime(now);
  const minute = Math.round(t.hour * 60);
  const due = routines
    .filter(r => r.dayType === t.dayType)
    .map(r => ({ r, lead: ((r.usualMinute - minute) % 1440 + 1440) % 1440 }))
    .map(({ r, lead }) => ({ r, lead: lead > 720 ? lead - 1440 : lead })) // minutes until the usual time; negative when late
    .filter(({ lead }) => lead <= ROUTINE.leadMin && lead >= -ROUTINE.lateMin)
    .sort((a, b) => Math.abs(a.lead) - Math.abs(b.lead))[0];
  if (!due) return null;
  const routine = due.r;

  const sameWay = open.filter(ride => finite(ride.pickup_lat) && finite(ride.destination_lat) &&
    km(routine.from, point(ride.pickup_lat, ride.pickup_lng)) <= ROUTINE.sameWayPickupKm &&
    km(routine.to, point(ride.destination_lat, ride.destination_lng)) <= ROUTINE.sameWayDropKm);
  const shareable = ride => rag.vehicleKey(ride.vehicle) !== "bike";
  const headingThere = heading.filter(ride => shareable(ride) && finite(ride.destination_lat) &&
    finite(ride.driver_lat) && finite(ride.driver_lng) &&
    km(routine.to, point(ride.destination_lat, ride.destination_lng)) <= ROUTINE.sameWayDropKm &&
    km(routine.from, point(ride.driver_lat, ride.driver_lng)) <= ROUTINE.headingKm);
  const nearbyDrivers = drivers.filter(d => finite(d.lat) && finite(d.lng) && km(routine.from, d) <= ROUTINE.nearbyDriverKm).length;

  const shareVehicle = rag.vehicleKey(routine.vehicle) === "bike" ? "Auto / E-rickshaw" : routine.vehicle;
  const when = due.lead > 0 ? `in about ${due.lead} min` : "now";
  let kind;
  let message;
  if (headingThere.length) {
    kind = "driver_heading";
    message = `A GoRide driver is heading toward ${routine.to.name} now, close to ${routine.from.name}. Book a shared ride for your usual ${routine.usualTime} trip?`;
  } else if (sameWay.length) {
    kind = "riders_same_way";
    message = `${sameWay.length} other ${sameWay.length === 1 ? "rider is" : "riders are"} going from ${routine.from.name} to ${routine.to.name} ${when === "now" ? "now" : "soon"}. Book a shared ride for your usual ${routine.usualTime} trip?`;
  } else {
    kind = "usual_trip";
    message = `Your usual ${routine.usualTime} ride from ${routine.from.name} to ${routine.to.name} is ${when}. ${nearbyDrivers ? `${nearbyDrivers} ${nearbyDrivers === 1 ? "driver is" : "drivers are"} nearby.` : ""} Book it now?`.replace(/\s+/g, " ").trim();
  }
  return {
    kind, message, routine,
    minutesUntilUsual: due.lead,
    driversHeading: headingThere.length,
    ridersSameWay: sameWay.length,
    nearbyDrivers,
    // A shared offer suggests an auto or car; the plain reminder keeps the rider's usual vehicle.
    booking: kind === "usual_trip"
      ? { pickup: routine.from, destination: routine.to, vehicle: routine.vehicle, note: "" }
      : { pickup: routine.from, destination: routine.to, vehicle: shareVehicle, note: "Happy to share this ride with riders going the same way." }
  };
}

/* ----------------------------------- demo ----------------------------------- */

/** One sample routine due shortly, on a busy route for this hour, with riders and a driver going that way. */
function demoRoutine(now = new Date()) {
  const t = rag.nepalTime(now);
  const inside = note => (note.days === "any" || note.days === t.dayType) && t.hour + 0.3 >= note.from && t.hour + 0.3 < note.to;
  const note = LOCAL_CONTEXT.find(n => inside(n) && DESTINATIONS[n.zone]) || { zone: "traffic-chowk" };
  const fromZone = rag.ZONES[note.zone];
  const toId = (DESTINATIONS[note.zone] || ["bus-park"]).find(id => rag.ZONES[id] && km(fromZone, rag.ZONES[id]) >= 1.5) || "bus-park";
  const toZone = rag.ZONES[toId];
  const usual = Math.ceil((Math.round(t.hour * 60) + 20) / 5) * 5;
  const routine = {
    id: `demo-${t.dayType}-${usual}`,
    from: { name: fromZone.name, lat: fromZone.lat, lng: fromZone.lng },
    to: { name: toZone.name, lat: toZone.lat, lng: toZone.lng },
    dayType: t.dayType, usualMinute: usual % 1440, usualTime: clock(usual), trips: 6, days: 6, vehicle: "Auto / E-rickshaw", demo: true
  };
  const offset = 0.0015;
  const others = {
    open: [{ pickup_lat: fromZone.lat + offset, pickup_lng: fromZone.lng, destination_lat: toZone.lat, destination_lng: toZone.lng + offset, vehicle: "Auto / E-rickshaw", status: "searching" }],
    heading: [{ destination_lat: toZone.lat - offset, destination_lng: toZone.lng, driver_lat: fromZone.lat - offset * 2, driver_lng: fromZone.lng + offset, vehicle: "Auto / E-rickshaw" }],
    drivers: [{ lat: fromZone.lat + offset, lng: fromZone.lng - offset }]
  };
  return { routine, others };
}

/**
 * Routines and the current offer for one rider.
 * input: { rides (the rider's own), open, heading, drivers, recentRide, now }
 */
function riderOffer(input = {}, { env = process.env } = {}) {
  const now = input.now ? new Date(input.now) : new Date();
  const routines = findRoutines(input.rides, { now });
  const realTrips = (input.rides || []).length;
  const useDemo = !routines.length && rag.demoMode(env, realTrips < ROUTINE.minTrips ? 0 : rag.MIN_REAL_RIDES);
  if (useDemo) {
    const { routine, others } = demoRoutine(now);
    const offer = offerFor([routine], { now, ...others, recentRide: input.recentRide });
    return {
      demo: true,
      note: "Sample routine: GoRide has not seen enough of your trips yet to know your regular rides.",
      routines: [routine],
      offer: offer ? { ...offer, demo: true } : null
    };
  }
  return {
    demo: false,
    note: null,
    routines,
    offer: offerFor(routines, { now, open: input.open, heading: input.heading, drivers: input.drivers, recentRide: input.recentRide })
  };
}

module.exports = { ROUTINE, findRoutines, offerFor, demoRoutine, riderOffer, clock };
