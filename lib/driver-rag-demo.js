"use strict";
/* Sample data for the driver hotspot assistant (lib/driver-rag.js).
 *
 * DEMO DATA ONLY. Nothing here is written to the database. It is used in memory
 * when the real ride history is too thin to show patterns (a new pilot has a
 * handful of test rides), and every response built with it says demo: true so
 * the app can label it.
 *
 * 1. LOCAL_CONTEXT: short notes about when Biratnagar places tend to be busy.
 *    They are working assumptions for the pilot, not measured facts. Edit them
 *    as the team learns the city; the retriever treats them as weak evidence
 *    that real trips outweigh.
 * 2. demoRides(): two weeks of synthetic trips that follow those notes, made
 *    with a fixed seed so the same day always gives the same sample.
 * 3. demoOpenRequests(): a few waiting requests for the current hour so the
 *    pooling view has something to show in a demo. */

// Zone ids match lib/driver-rag.js ZONES.
const LOCAL_CONTEXT = [
  { id: "ctx-koshi-opd", zone: "koshi-hospital", days: "weekday", from: 7, to: 11, boost: 1.2,
    text: "Koshi Hospital outpatient queues fill early on working days; patients and visitors leave between late morning and noon." },
  { id: "ctx-koshi-visit", zone: "koshi-hospital", days: "any", from: 16, to: 19, boost: 0.8,
    text: "Evening visiting time brings families to and from Koshi Hospital." },
  { id: "ctx-nobel", zone: "nobel-medical", days: "any", from: 8, to: 13, boost: 1.0,
    text: "Nobel Medical College hospital draws patients from Kanchanbari and outside the city through the morning." },
  { id: "ctx-birat-medical", zone: "birat-medical", days: "weekday", from: 8, to: 12, boost: 0.6,
    text: "Birat Medical College sees morning patient traffic on working days." },
  { id: "ctx-buspark-dawn", zone: "bus-park", days: "any", from: 5, to: 8, boost: 1.4,
    text: "Night buses from Kathmandu and other districts reach Biratnagar Bus Park around dawn; passengers need last-mile rides." },
  { id: "ctx-buspark-evening", zone: "bus-park", days: "any", from: 16, to: 20, boost: 1.0,
    text: "Evening departures fill Bus Park with people arriving with luggage from across the city." },
  { id: "ctx-campus-morning", zone: "morang-campus", days: "weekday", from: 6, to: 9, boost: 1.0,
    text: "Mahendra Morang Campus morning shift starts early; students arrive from Tinpaini, Jatuwa and Hatkhola." },
  { id: "ctx-campus-afternoon", zone: "morang-campus", days: "weekday", from: 13, to: 16, boost: 0.9,
    text: "Afternoon classes let out at Mahendra Morang Campus and nearby colleges." },
  { id: "ctx-traffic-chowk", zone: "traffic-chowk", days: "any", from: 9, to: 20, boost: 0.9,
    text: "Traffic Chowk is the commercial centre: steady pickups through business hours, peaking around office closing time." },
  { id: "ctx-bhatbhateni", zone: "bhatbhateni", days: "any", from: 16, to: 21, boost: 1.0,
    text: "Shoppers leave Bhatbhateni Supermarket with bags in the evening, more on Saturdays." },
  { id: "ctx-bhatbhateni-sat", zone: "bhatbhateni", days: "saturday", from: 11, to: 20, boost: 1.2,
    text: "Saturday is the main shopping day at Bhatbhateni and Traffic Chowk shops." },
  { id: "ctx-airport", zone: "airport", days: "any", from: 9, to: 17, boost: 0.8,
    text: "Domestic flights from Kathmandu land through the day; arrivals want rides into the city with luggage." },
  { id: "ctx-rani", zone: "rani", days: "any", from: 8, to: 18, boost: 0.7,
    text: "Rani customs point and the Jogbani border crossing keep a steady flow of traders and shoppers." },
  { id: "ctx-rani-mandir-sat", zone: "rani-mandir", days: "saturday", from: 6, to: 11, boost: 0.9,
    text: "Saturday morning temple visits bring families to Rani Mandir." },
  { id: "ctx-bargachhi", zone: "bargachhi", days: "weekday", from: 8, to: 10, boost: 0.7,
    text: "Bargachhi Chowk is a commuter junction on the north side; office-goers leave toward the centre in the morning." },
  { id: "ctx-rangashala", zone: "rangashala", days: "saturday", from: 14, to: 18, boost: 0.6,
    text: "Matches and events at Sahid Rangashala end in the late afternoon on Saturdays." }
];

// Mulberry32: small deterministic generator.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NPT_OFFSET_MS = 345 * 60000;

function distanceKm(a, b) {
  const rad = d => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

/** UTC instant for a Nepal-time day (days back from `now`) and hour. */
function nptInstant(now, daysBack, hour, minute) {
  const local = new Date(now.getTime() + NPT_OFFSET_MS);
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - daysBack, hour, minute);
  return new Date(day - NPT_OFFSET_MS);
}

const VEHICLES = ["Bike", "Bike", "Auto / E-rickshaw", "Auto / E-rickshaw", "Car"];
const DESTINATIONS = {
  "koshi-hospital": ["traffic-chowk", "bus-park", "hatkhola", "tinpaini", "rani"],
  "nobel-medical": ["kanchanbari", "traffic-chowk", "bargachhi", "jatuwa"],
  "birat-medical": ["traffic-chowk", "roadsesbari", "munalpath"],
  "bus-park": ["traffic-chowk", "morang-campus", "koshi-hospital", "bargachhi", "jatuwa", "tinpaini"],
  "morang-campus": ["tinpaini", "jatuwa", "hatkhola", "bus-park", "bargachhi"],
  "traffic-chowk": ["bus-park", "koshi-hospital", "bargachhi", "jatuwa", "tinpaini", "airport"],
  "bhatbhateni": ["tinpaini", "munalpath", "roadsesbari", "bargachhi", "jatuwa"],
  "airport": ["traffic-chowk", "bhatbhateni", "bargachhi"],
  "rani": ["traffic-chowk", "bus-park", "hatkhola"],
  "rani-mandir": ["traffic-chowk", "hatkhola"],
  "bargachhi": ["traffic-chowk", "koshi-hospital", "morang-campus"],
  "rangashala": ["traffic-chowk", "tinpaini", "bargachhi"]
};

/**
 * Two weeks of synthetic rides shaped by LOCAL_CONTEXT.
 * zones: map of zone id -> { lat, lng } (from lib/driver-rag.js).
 * Returns rows in the same shape as the rides query: pickup, destination, coords, vehicle, fare, status, created_at.
 */
function demoRides(zones, { now = new Date(), days = 14 } = {}) {
  const local = new Date(now.getTime() + NPT_OFFSET_MS);
  const rand = seeded(Number(`${local.getUTCFullYear()}${local.getUTCMonth() + 1}${local.getUTCDate()}`));
  const rows = [];
  for (let back = 1; back <= days; back += 1) {
    const dayOfWeek = new Date(nptInstant(now, back, 12, 0).getTime() + NPT_OFFSET_MS).getUTCDay();
    const saturday = dayOfWeek === 6;
    for (const note of LOCAL_CONTEXT) {
      if (note.days === "weekday" && saturday) continue;
      if (note.days === "saturday" && !saturday) continue;
      const from = zones[note.zone];
      if (!from) continue;
      for (let hour = note.from; hour < note.to; hour += 1) {
        // About one ride per busy hour per note, scaled by how strong the note is.
        const expected = note.boost * (1.4 + rand() * 1.4);
        const count = Math.floor(expected + rand());
        for (let i = 0; i < count; i += 1) {
          const options = DESTINATIONS[note.zone] || ["traffic-chowk"];
          const toId = options[Math.floor(rand() * options.length)];
          const to = zones[toId];
          if (!to) continue;
          const jitter = () => (rand() - 0.5) * 0.004; // about ±200 m
          const vehicle = VEHICLES[Math.floor(rand() * VEHICLES.length)];
          const pickup = { lat: from.lat + jitter(), lng: from.lng + jitter() };
          const dest = { lat: to.lat + jitter(), lng: to.lng + jitter() };
          rows.push({
            id: `demo-${back}-${note.id}-${hour}-${i}`,
            pickup: from.name, destination: to.name,
            pickup_lat: pickup.lat, pickup_lng: pickup.lng,
            destination_lat: dest.lat, destination_lng: dest.lng,
            vehicle, status: "completed",
            created_at: nptInstant(now, back, hour, Math.floor(rand() * 60)),
            demo: true
          });
        }
      }
    }
  }
  return rows;
}

/**
 * A handful of waiting requests in this hour's busiest areas, for the pooling demo.
 * busyZones: area ids, busiest first. Two riders in the busiest area head the same way so a pool can form.
 */
function demoOpenRequests(zones, { now = new Date(), busyZones = [] } = {}) {
  const local = new Date(now.getTime() + NPT_OFFSET_MS);
  const rand = seeded(local.getUTCHours() * 7919 + local.getUTCDate());
  const areas = busyZones.filter(id => zones[id]).slice(0, 3);
  if (!areas.length) areas.push("traffic-chowk");
  const plan = [];
  areas.forEach((fromId, rank) => {
    const all = (DESTINATIONS[fromId] || ["traffic-chowk", "bus-park"]).filter(id => id !== fromId && zones[id]);
    // Riders who share a ride are going somewhere worth sharing: at least 1.5 km away.
    const far = all.filter(id => distanceKm(zones[fromId], zones[id]) >= 1.5);
    const options = far.length ? far : all;
    const main = options[Math.floor(rand() * options.length)] || "traffic-chowk";
    const count = [3, 2, 1][rank];
    for (let i = 0; i < count; i += 1) plan.push([fromId, i === 2 ? options[(options.indexOf(main) + 1) % options.length] : main]);
  });
  return plan.map(([fromId, toId], index) => {
    const from = zones[fromId];
    const to = zones[toId];
    const jitter = () => (rand() - 0.5) * 0.003;
    return {
      id: `demo-open-${index}`,
      pickup: from.name, destination: to.name,
      pickup_lat: from.lat + jitter(), pickup_lng: from.lng + jitter(),
      destination_lat: to.lat + jitter(), destination_lng: to.lng + jitter(),
      vehicle: index === plan.length - 1 ? "Car" : "Auto / E-rickshaw",
      status: "searching",
      created_at: new Date(now.getTime() - Math.floor(rand() * 8 * 60000)),
      demo: true
    };
  });
}

module.exports = { LOCAL_CONTEXT, DESTINATIONS, demoRides, demoOpenRequests, seeded, nptInstant };
