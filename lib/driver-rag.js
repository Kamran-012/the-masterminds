"use strict";
/* Driver hotspot assistant: a local retrieval-augmented (RAG) pipeline that tells
 * a driver where passengers are likely to be in the next hour, and which waiting
 * requests or busy routes suit a shared (pooled) ride.
 *
 *   ride history (Postgres)  ->  area x time-slot profiles + local notes  ->
 *   retrieve the profiles closest to "now" (time of day, day type)  ->
 *   rules rank areas (expected rides / nearby drivers / travel time)  ->
 *   Gemini reads ONLY the retrieved aggregates and explains or re-orders the
 *   candidates  ->  answer.
 *
 * "Local" means the index is built and searched inside the backend process from
 * the app's own database; no hosted vector service is involved. Gemini receives
 * area names, counts, the hour and the vehicle type. Never names, phone numbers,
 * exact coordinates, ride ids or chat.
 *
 * Every step degrades: thin history -> labelled sample data (lib/driver-rag-demo.js);
 * no key, timeout or a bad model answer -> the rules ranking and wording. */

const { LANDMARKS } = require("./biratnagar-landmarks");
const { LOCAL_CONTEXT, demoRides, demoOpenRequests } = require("./driver-rag-demo");
const geminiModels = require("./gemini-models");
const matching = require("./matching");

/* ---------------------------------- areas ---------------------------------- */

const ZONE_DEFS = [
  ["traffic-chowk", "Traffic Chowk"], ["koshi-hospital", "Koshi Hospital"], ["airport", "Biratnagar Airport"],
  ["rani", "Rani"], ["rani-mandir", "Rani Mandir"], ["nobel-medical", "Nobel Medical College"],
  ["birat-medical", "Birat Medical College"], ["bargachhi", "Bargachhi Chowk"], ["bhatbhateni", "Bhatbhateni Supermarket"],
  ["morang-campus", "Mahendra Morang Campus"], ["bus-park", "Biratnagar Bus Park"], ["hatkhola", "Hatkhola"],
  ["kanchanbari", "Kanchanbari"], ["jatuwa", "Jatuwa"], ["bhatta-chowk", "Bhatta Chowk"], ["pushpalal", "Pushpalal Chowk"],
  ["bhrikuti", "Bhrikuti Chowk"], ["shanti-chowk", "Shanti Chowk"], ["tinpaini", "Tinpaini"], ["munalpath", "Munalpath"],
  ["roadsesbari", "Roadsesbari"], ["jute-mills", "Biratnagar Jute Mills"], ["rangashala", "Sahid Rangashala"]
];

const ZONES = Object.fromEntries(ZONE_DEFS.map(([id, name]) => {
  const landmark = LANDMARKS.find(item => item.name === name);
  if (!landmark) throw new Error(`driver-rag: landmark ${name} is missing from biratnagar-landmarks.js`);
  return [id, { id, name, ne: landmark.ne, lat: landmark.lat, lng: landmark.lng, aliases: landmark.aliases || [] }];
}));
const ZONE_LIST = Object.values(ZONES);
const ZONE_RADIUS_KM = 2;
const NEARBY_DRIVER_KM = 1.5;

const km = (a, b) => matching.haversine(a.lat, a.lng, b.lat, b.lng);
const finite = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

/** Area id for a point, or for a typed pickup name when the ride has no pin. */
function assignZone(lat, lng, text) {
  if (finite(lat) && finite(lng)) {
    let best = null;
    for (const zone of ZONE_LIST) {
      const d = km({ lat: Number(lat), lng: Number(lng) }, zone);
      if (d !== null && d <= ZONE_RADIUS_KM && (!best || d < best.d)) best = { id: zone.id, d };
    }
    if (best) return best.id;
  }
  const words = String(text || "").toLowerCase();
  if (!words) return null;
  let match = null;
  for (const zone of ZONE_LIST) {
    for (const alias of [zone.name.toLowerCase(), ...zone.aliases]) {
      if (alias.length >= 4 && words.includes(alias) && (!match || alias.length > match.len)) match = { id: zone.id, len: alias.length };
    }
  }
  return match ? match.id : null;
}

/* ----------------------------------- time ----------------------------------- */

const NPT_OFFSET_MS = 345 * 60000; // Nepal Time, UTC+05:45. Vercel runs in UTC.
const SLOT_HOURS = 2;
const SLOTS = 24 / SLOT_HOURS;

/** Nepal local hour (fractional), weekday and day type. Saturday is the weekly holiday. */
function nepalTime(date) {
  const local = new Date(new Date(date).getTime() + NPT_OFFSET_MS);
  const hour = local.getUTCHours() + local.getUTCMinutes() / 60;
  const dow = local.getUTCDay();
  return { hour, dow, dayType: dow === 6 ? "saturday" : "weekday", dayKey: local.toISOString().slice(0, 10) };
}

const hourGap = (a, b) => { const d = Math.abs(a - b) % 24; return Math.min(d, 24 - d); };
/** 1 at the same hour, about 0.75 two hours away, about 0.3 four hours away, near 0 by six. */
const timeKernel = gap => ((1 + Math.cos((2 * Math.PI * gap) / 24)) / 2) ** 4;
const dayKernel = (docDay, queryDay) => (docDay === "any" || docDay === queryDay ? 1 : 0.35);

/* ---------------------------------- index ---------------------------------- */

const HISTORY_DAYS = 28;

/** Area x day type x 2-hour slot profiles from ride rows, plus the local notes as documents. */
function buildIndex(rides, { now = new Date() } = {}) {
  const nowMs = new Date(now).getTime();
  const cutoff = nowMs - HISTORY_DAYS * 86400000;
  const cells = new Map();
  let earliest = nowMs;
  let used = 0;
  for (const ride of rides || []) {
    const at = new Date(ride.created_at || ride.createdAt).getTime();
    if (!Number.isFinite(at) || at < cutoff || at > nowMs) continue;
    const zone = assignZone(ride.pickup_lat, ride.pickup_lng, ride.pickup);
    if (!zone) continue;
    used += 1;
    earliest = Math.min(earliest, at);
    const t = nepalTime(at);
    const slot = Math.floor(t.hour / SLOT_HOURS);
    const key = `${zone}|${t.dayType}|${slot}`;
    if (!cells.has(key)) cells.set(key, { zone, dayType: t.dayType, slot, pickups: 0, to: new Map(), vehicles: new Map() });
    const cell = cells.get(key);
    cell.pickups += 1;
    const toZone = assignZone(ride.destination_lat, ride.destination_lng, ride.destination);
    if (toZone && toZone !== zone) cell.to.set(toZone, (cell.to.get(toZone) || 0) + 1);
    const vehicle = vehicleKey(ride.vehicle);
    cell.vehicles.set(vehicle, (cell.vehicles.get(vehicle) || 0) + 1);
  }

  // How many weekdays and Saturdays the history covers, so counts become "per hour on such a day".
  const covered = { weekday: 0, saturday: 0 };
  const seen = new Set();
  for (let t = earliest; t <= nowMs; t += 86400000) {
    const day = nepalTime(t);
    if (!seen.has(day.dayKey)) { seen.add(day.dayKey); covered[day.dayType] += 1; }
  }
  covered.weekday = Math.max(1, covered.weekday);
  covered.saturday = Math.max(1, covered.saturday);

  const docs = [];
  for (const cell of cells.values()) {
    const perHour = cell.pickups / (covered[cell.dayType] * SLOT_HOURS);
    const top = [...cell.to.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const zone = ZONES[cell.zone];
    const from = String(cell.slot * SLOT_HOURS).padStart(2, "0");
    const to = String((cell.slot + 1) * SLOT_HOURS).padStart(2, "0");
    docs.push({
      id: `hist:${cell.zone}:${cell.dayType}:${cell.slot}`,
      kind: "history", zone: cell.zone, dayType: cell.dayType,
      centre: cell.slot * SLOT_HOURS + SLOT_HOURS / 2, from: cell.slot * SLOT_HOURS, to: (cell.slot + 1) * SLOT_HOURS,
      pickups: cell.pickups, perHour,
      destinations: top.map(([id, n]) => ({ zone: id, perHour: n / (covered[cell.dayType] * SLOT_HOURS) })),
      vehicles: Object.fromEntries(cell.vehicles),
      text: `${zone.name}, ${cell.dayType === "saturday" ? "Saturdays" : "weekdays"} ${from}:00-${to}:00: ` +
        `about ${round(perHour)} pickups an hour` +
        (top.length ? `, mostly to ${top.map(([id]) => ZONES[id].name).join(", ")}` : "") + "."
    });
  }
  for (const note of LOCAL_CONTEXT) {
    if (!ZONES[note.zone]) continue;
    docs.push({ id: note.id, kind: "context", zone: note.zone, dayType: note.days, from: note.from, to: note.to, boost: note.boost, text: note.text });
  }
  return { docs, rides: used, covered, builtAt: nowMs };
}

function vehicleKey(value) {
  const v = String(value || "").toLowerCase();
  if (v.includes("car")) return "car";
  if (v.includes("auto") || v.includes("rickshaw")) return "auto";
  if (v.includes("bike")) return "bike";
  return "any";
}

/** How close a document is to the query moment (time of day and day type), 0 to 1. */
function similarity(doc, query) {
  const target = query.hour + 0.5; // the coming hour
  let gap;
  if (doc.kind === "context") {
    const inside = doc.from <= doc.to ? target >= doc.from && target < doc.to : target >= doc.from || target < doc.to;
    gap = inside ? 0 : Math.min(hourGap(target, doc.from), hourGap(target, doc.to));
  } else {
    gap = hourGap(target, doc.centre);
  }
  return timeKernel(gap) * dayKernel(doc.dayType, query.dayType);
}

/** Retrieval step: the documents that best describe this moment, strongest evidence first. */
function retrieve(index, query, { limit = 12, minSimilarity = 0.3 } = {}) {
  return index.docs
    .map(doc => ({ doc, sim: similarity(doc, query) }))
    .filter(item => item.sim >= minSimilarity)
    .sort((a, b) => b.sim * weight(b.doc) - a.sim * weight(a.doc))
    .slice(0, limit);
}
const weight = doc => (doc.kind === "history" ? 0.5 + doc.perHour : doc.boost * 0.6);

/* --------------------------------- ranking --------------------------------- */

const CONTEXT_RIDES_PER_BOOST = 0.35; // a local note is weak evidence next to real trips
const OPEN_REQUEST_WEIGHT = 1;

const OTHER_DAY_PRIOR_DAYS = 0.5; // how much the other day type counts when this one has few days of history

/** Rides per hour at a fractional hour, read between the two nearest slot centres (empty slots are 0). */
function rateAt(rates, zone, dayType, hour) {
  const pos = ((hour - SLOT_HOURS / 2) / SLOT_HOURS + SLOTS) % SLOTS;
  const a = Math.floor(pos);
  const b = (a + 1) % SLOTS;
  const f = pos - a;
  return (rates.get(`${zone}|${dayType}|${a}`) || 0) * (1 - f) + (rates.get(`${zone}|${dayType}|${b}`) || 0) * f;
}

/** Expected pickups in the coming hour for every area, plus the local notes that apply now. */
function expectedDemand(index, query) {
  const rates = new Map();
  for (const doc of index.docs) {
    if (doc.kind === "history") rates.set(`${doc.zone}|${doc.dayType}|${(doc.centre - SLOT_HOURS / 2) / SLOT_HOURS}`, doc.perHour);
  }
  const other = query.dayType === "saturday" ? "weekday" : "saturday";
  const sameDays = index.covered?.[query.dayType] || 1;
  const target = query.hour + 0.5;
  const out = new Map(ZONE_LIST.map(zone => [zone.id, { history: 0, context: 0, notes: [] }]));
  for (const zone of ZONE_LIST) {
    // Shrink toward the other day type when this one has only a few days of history.
    const same = rateAt(rates, zone.id, query.dayType, target);
    const alt = rateAt(rates, zone.id, other, target);
    out.get(zone.id).history = (sameDays * same + OTHER_DAY_PRIOR_DAYS * alt) / (sameDays + OTHER_DAY_PRIOR_DAYS);
  }
  for (const doc of index.docs) {
    if (doc.kind !== "context") continue;
    const sim = similarity(doc, query);
    if (sim < 0.3) continue;
    const entry = out.get(doc.zone);
    entry.context += doc.boost * sim * CONTEXT_RIDES_PER_BOOST;
    entry.notes.push({ text: doc.text, sim });
  }
  for (const entry of out.values()) entry.notes.sort((a, b) => b.sim - a.sim);
  return out;
}

/**
 * Rank areas for one driver.
 * open: waiting requests [{ pickup_lat, pickup_lng, pickup }], drivers: other available drivers [{ lat, lng }].
 */
function rankHotspots(index, { query, driver, open = [], drivers = [], limit = 3 }) {
  const demand = expectedDemand(index, query);
  const waiting = new Map();
  for (const ride of open) {
    const zone = assignZone(ride.pickup_lat, ride.pickup_lng, ride.pickup);
    if (zone) waiting.set(zone, (waiting.get(zone) || 0) + 1);
  }
  const ranked = [];
  for (const zone of ZONE_LIST) {
    const d = demand.get(zone.id);
    const openNow = waiting.get(zone.id) || 0;
    const expected = d.history + d.context + OPEN_REQUEST_WEIGHT * openNow;
    if (expected < 0.15) continue;
    const nearbyDrivers = drivers.filter(p => finite(p.lat) && finite(p.lng) && km(p, zone) <= NEARBY_DRIVER_KM).length;
    const distanceKm = driver && finite(driver.lat) && finite(driver.lng) ? km(driver, zone) : null;
    const etaMinutes = distanceKm === null ? null : matching.estimateEtaMinutes(distanceKm, driver.vehicle);
    const travel = etaMinutes === null ? 1 : 1 / (1 + etaMinutes / 15);
    const score = (expected / (1 + nearbyDrivers)) * travel;
    ranked.push({
      zone: { id: zone.id, name: zone.name, ne: zone.ne, lat: zone.lat, lng: zone.lng },
      expectedRidesNextHour: round(expected), openNow, nearbyDrivers,
      distanceKm: distanceKm === null ? null : round(distanceKm), etaMinutes,
      score: round(score, 3),
      evidence: { history: round(d.history, 2), localNotes: round(d.context, 2) },
      reasons: ruleReasons({ zone, d, openNow, nearbyDrivers, query, etaMinutes })
    });
  }
  ranked.sort((a, b) => b.score - a.score || b.expectedRidesNextHour - a.expectedRidesNextHour);
  return ranked.slice(0, limit);
}

function ruleReasons({ d, openNow, nearbyDrivers, query, etaMinutes }) {
  const reasons = [];
  const day = query.dayType === "saturday" ? "Saturdays" : "weekdays";
  if (d.history >= 0.2) reasons.push(`About ${round(d.history)} pickups an hour here at this time on ${day}.`);
  if (openNow) reasons.push(`${openNow} ${openNow === 1 ? "passenger is" : "passengers are"} waiting here now.`);
  if (d.notes[0]) reasons.push(d.notes[0].text);
  reasons.push(nearbyDrivers ? `${nearbyDrivers} other ${nearbyDrivers === 1 ? "driver is" : "drivers are"} nearby.` : "No other GoRide driver is nearby.");
  if (etaMinutes !== null) reasons.push(`About ${etaMinutes} min away.`);
  return reasons;
}

/* --------------------------------- pooling --------------------------------- */

const POOL = {
  pickupKm: 0.8,        // riders picked up within this distance of the first rider
  maxAgeMin: 20,        // only requests that are still fresh
  detourRatio: 1.4,     // a rider's pooled trip may be at most 40% longer
  detourSlackKm: 0.5,   // plus a little for very short trips
  minSavedShare: 0.15,  // the shared trip must save at least 15% of the separate trips' distance
  capacity: { auto: 3, car: 3, bike: 1, any: 3 }
};

/** Greedy nearest-neighbour route through the pickups, then the drops. */
function poolRoute(group) {
  const stops = [];
  let here = { lat: Number(group[0].pickup_lat), lng: Number(group[0].pickup_lng) };
  const pickups = group.slice(1);
  stops.push({ ride: group[0], type: "pickup", at: here });
  while (pickups.length) {
    pickups.sort((a, b) => km(here, { lat: +a.pickup_lat, lng: +a.pickup_lng }) - km(here, { lat: +b.pickup_lat, lng: +b.pickup_lng }));
    const next = pickups.shift();
    here = { lat: Number(next.pickup_lat), lng: Number(next.pickup_lng) };
    stops.push({ ride: next, type: "pickup", at: here });
  }
  const drops = group.slice();
  while (drops.length) {
    drops.sort((a, b) => km(here, { lat: +a.destination_lat, lng: +a.destination_lng }) - km(here, { lat: +b.destination_lat, lng: +b.destination_lng }));
    const next = drops.shift();
    here = { lat: Number(next.destination_lat), lng: Number(next.destination_lng) };
    stops.push({ ride: next, type: "drop", at: here });
  }
  let total = 0;
  const onBoard = new Map();
  const travelled = new Map();
  for (let i = 0; i < stops.length; i += 1) {
    if (i > 0) {
      const leg = km(stops[i - 1].at, stops[i].at);
      total += leg;
      for (const id of onBoard.keys()) travelled.set(id, (travelled.get(id) || 0) + leg);
    }
    if (stops[i].type === "pickup") onBoard.set(stops[i].ride.id, true);
    else onBoard.delete(stops[i].ride.id);
  }
  return { totalKm: total, travelled, stops };
}

function soloKm(ride) {
  return km({ lat: +ride.pickup_lat, lng: +ride.pickup_lng }, { lat: +ride.destination_lat, lng: +ride.destination_lng });
}

function poolWorks(group) {
  const route = poolRoute(group);
  let worst = 1;
  for (const ride of group) {
    const solo = soloKm(ride);
    const pooled = route.travelled.get(ride.id) || 0;
    if (pooled > solo * POOL.detourRatio + POOL.detourSlackKm) return null;
    worst = Math.max(worst, solo > 0 ? pooled / solo : 1);
  }
  return { route, worst };
}

/**
 * Group waiting requests that can share one auto or car.
 * Returns [{ size, pickupArea, dropAreas, routeKm, soloKm, savedKm, maxDetourPct, vehicle, rideIds }].
 */
function findPools(open, { now = new Date() } = {}) {
  const nowMs = new Date(now).getTime();
  const eligible = (open || []).filter(ride =>
    ride.status === "searching" &&
    [ride.pickup_lat, ride.pickup_lng, ride.destination_lat, ride.destination_lng].every(finite) &&
    vehicleKey(ride.vehicle) !== "bike" &&
    nowMs - new Date(ride.created_at).getTime() <= POOL.maxAgeMin * 60000 &&
    soloKm(ride) > 0.3
  ).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const used = new Set();
  const pools = [];
  for (const seed of eligible) {
    if (used.has(seed.id)) continue;
    const vehicle = vehicleKey(seed.vehicle);
    const capacity = POOL.capacity[vehicle] || 3;
    let group = [seed];
    const seedPickup = { lat: +seed.pickup_lat, lng: +seed.pickup_lng };
    const partners = eligible
      .filter(other => other !== seed && !used.has(other.id) && vehicleKey(other.vehicle) === vehicle &&
        km(seedPickup, { lat: +other.pickup_lat, lng: +other.pickup_lng }) <= POOL.pickupKm)
      .sort((a, b) => km(seedPickup, { lat: +a.pickup_lat, lng: +a.pickup_lng }) - km(seedPickup, { lat: +b.pickup_lat, lng: +b.pickup_lng }));
    for (const partner of partners) {
      if (group.length >= capacity) break;
      if (poolWorks([...group, partner])) group = [...group, partner];
    }
    if (group.length < 2) continue;
    const { route, worst } = poolWorks(group);
    const solo = group.reduce((sum, ride) => sum + soloKm(ride), 0);
    if (solo - route.totalKm < solo * POOL.minSavedShare) continue;
    group.forEach(ride => used.add(ride.id));
    const pickupZone = assignZone(seed.pickup_lat, seed.pickup_lng, seed.pickup);
    const dropAreas = [...new Set(group.map(ride => {
      const zone = assignZone(ride.destination_lat, ride.destination_lng, ride.destination);
      return zone ? ZONES[zone].name : "Nearby drop";
    }))];
    pools.push({
      size: group.length,
      vehicle: vehicle === "car" ? "Car" : "Auto / E-rickshaw",
      pickupArea: pickupZone ? ZONES[pickupZone].name : "Nearby pickup",
      dropAreas,
      routeKm: round(route.totalKm),
      soloKm: round(solo),
      savedKm: round(Math.max(0, solo - route.totalKm)),
      maxDetourPct: Math.round((worst - 1) * 100),
      rideIds: group.map(ride => ride.id),
      demo: group.some(ride => ride.demo === true)
    });
  }
  return pools.sort((a, b) => b.savedKm - a.savedKm);
}

/** Busy area-to-area routes at this time of day: good places to offer shared seats. */
function poolCorridors(index, query, { limit = 3, minPerHour = 0.3, minKm = 1 } = {}) {
  const corridors = new Map();
  for (const doc of index.docs) {
    if (doc.kind !== "history") continue;
    const sim = similarity(doc, query);
    if (sim < 0.5) continue;
    for (const dest of doc.destinations) {
      const key = `${doc.zone}>${dest.zone}`;
      corridors.set(key, (corridors.get(key) || 0) + dest.perHour * sim);
    }
  }
  return [...corridors.entries()]
    .filter(([key, perHour]) => {
      const [from, to] = key.split(">");
      return perHour >= minPerHour && km(ZONES[from], ZONES[to]) >= minKm;
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, perHour]) => {
      const [from, to] = key.split(">");
      return { from: ZONES[from].name, to: ZONES[to].name, fromId: from, toId: to, ridersPerHour: round(perHour), distanceKm: round(km(ZONES[from], ZONES[to])) };
    });
}

/* ---------------------------------- Gemini ---------------------------------- */

const DEFAULT_TIMEOUT_MS = 8000;
const CACHE_MS = 5 * 60000;
const cache = new Map();

function settings(env = process.env) {
  return {
    apiKey: String(env.GEMINI_API_KEY || ""),
    model: geminiModels.textModel(env),
    timeoutMs: Math.max(1000, Math.min(20000, Number(env.DRIVER_RAG_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS))
  };
}

/** Prompt: only aggregates. The candidates' ids are the only valid answers. */
function buildPrompt({ query, vehicle, lang, driverArea, retrieved, hotspots, pools, corridors }) {
  const hh = String(Math.floor(query.hour)).padStart(2, "0");
  const mm = String(Math.floor((query.hour % 1) * 60)).padStart(2, "0");
  const lines = [
    "You advise a GoRide driver in Biratnagar, Nepal, where to wait for passengers in the next hour.",
    `Now: ${hh}:${mm} Nepal time on a ${query.dayType === "saturday" ? "Saturday (weekly holiday)" : "working day"}. Driver's vehicle: ${vehicle}. Driver is near: ${driverArea || "unknown"}.`,
    "",
    "Rules:",
    "- Use only the evidence below. Do not invent places, numbers, events or guarantees of income.",
    "- Choose up to 3 areas ONLY from the candidate list, best first, by zone_id. Prefer more expected rides per nearby driver and a shorter drive.",
    "- Each reason: one sentence, at most 20 words, citing the evidence (time pattern, waiting riders, competition, distance).",
    "- Never suggest unsafe or illegal driving. Counts are estimates.",
    vehicle === "Bike" ? "- A bike carries one passenger: say pooling is for autos and cars." : "- pooling_tip: one practical sentence about sharing seats on the pools or routes below, or empty if none.",
    `- Write summary, reasons and pooling_tip in ${lang === "ne" ? "simple Nepali (Devanagari)" : "plain English"}.`,
    "",
    "Retrieved evidence (time-and-area profiles from GoRide trips, and local notes):"
  ];
  for (const { doc, sim } of retrieved) lines.push(`- [${doc.kind}, relevance ${round(sim, 2)}] ${doc.text}`);
  lines.push("", "Candidate areas:");
  for (const h of hotspots) {
    lines.push(`- zone_id=${h.zone.id}, name=${JSON.stringify(h.zone.name)}, expected_rides_next_hour=${h.expectedRidesNextHour}, ` +
      `waiting_now=${h.openNow}, other_drivers_nearby=${h.nearbyDrivers}, drive_minutes=${h.etaMinutes ?? "unknown"}`);
  }
  if (pools.length) {
    lines.push("", "Waiting requests that can share one vehicle:");
    for (const p of pools) lines.push(`- ${p.size} riders from ${p.pickupArea} to ${p.dropAreas.join(" and ")}, saves ${p.savedKm} km, longest detour ${p.maxDetourPct}%`);
  }
  if (corridors.length) {
    lines.push("", "Busy routes at this hour:");
    for (const c of corridors) lines.push(`- ${c.from} to ${c.to}: about ${c.ridersPerHour} riders an hour, ${c.distanceKm} km`);
  }
  return lines.join("\n");
}

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING", description: "One or two sentences, at most 35 words." },
    hotspots: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { zone_id: { type: "STRING" }, reason: { type: "STRING" } }, required: ["zone_id", "reason"] }
    },
    pooling_tip: { type: "STRING" }
  },
  required: ["summary", "hotspots"]
};

/**
 * Ask Gemini to explain and order the candidates. Returns
 * { used, model, ms, error, cached, summary, order: [{ id, reason }], poolingTip }.
 */
async function analyze(context, { env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const { apiKey, model, timeoutMs } = settings(env);
  const base = { used: false, model: apiKey ? model : null, ms: null, error: null, cached: false, summary: null, order: [], poolingTip: null };
  if (!apiKey) return { ...base, error: "no_key" };
  if (!context.hotspots.length) return { ...base, error: "no_candidates" };
  const prompt = buildPrompt(context);
  const key = `${model}|${prompt}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return { ...hit.answer, cached: true };

  const started = Date.now();
  let payload;
  try {
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
          responseSchema: RESPONSE_SCHEMA,
          maxOutputTokens: 600,
          thinkingConfig: geminiModels.quickThinking(model)
        }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return { ...base, ms: Date.now() - started, error: response.status === 429 ? "busy" : `http_${response.status}` };
    payload = await response.json();
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    return { ...base, ms: Date.now() - started, error: timedOut ? "timeout" : "unreachable" };
  }
  const ms = Date.now() - started;
  let parsed;
  try {
    parsed = JSON.parse(payload?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("") || "");
  } catch {
    return { ...base, ms, error: "bad_answer" };
  }
  const allowed = new Set(context.hotspots.map(h => h.zone.id));
  const order = [];
  for (const item of Array.isArray(parsed?.hotspots) ? parsed.hotspots : []) {
    const id = String(item?.zone_id || "");
    // Only candidate areas, each once. Anything else means the answer is not grounded.
    if (!allowed.has(id)) return { ...base, ms, error: "bad_answer" };
    if (order.some(o => o.id === id)) continue;
    order.push({ id, reason: clip(item.reason, 200) });
  }
  const summary = clip(parsed?.summary, 400);
  if (!order.length || !summary) return { ...base, ms, error: "bad_answer" };
  const answer = { ...base, used: true, ms, summary, order, poolingTip: clip(parsed?.pooling_tip, 300) || null };
  cache.set(key, { at: now, answer });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return answer;
}

const clip = (value, max) => String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
function clearCache() { cache.clear(); }

/* ---------------------------------- answer ---------------------------------- */

const MIN_REAL_RIDES = 40;

/** Whether to fill in sample data: GORIDE_HOTSPOT_DEMO = auto (default), on or off. */
function demoMode(env, realRides) {
  const setting = String(env.GORIDE_HOTSPOT_DEMO || "auto").toLowerCase();
  if (setting === "off") return false;
  if (setting === "on") return true;
  return realRides < MIN_REAL_RIDES;
}

/**
 * Full suggestion for one driver.
 * input: { rides (history rows), open (waiting requests), drivers (other available drivers), driver: { lat, lng, vehicle }, now, lang, includeRideIds }
 * deps: { env, fetchImpl }
 */
async function suggest(input = {}, deps = {}) {
  const env = deps.env || process.env;
  const now = input.now ? new Date(input.now) : new Date();
  const query = nepalTime(now);
  const lang = input.lang === "ne" ? "ne" : "en";
  const driver = input.driver || {};
  const vehicle = ["Bike", "Car"].includes(driver.vehicle) ? driver.vehicle : driver.vehicle ? "Auto / E-rickshaw" : "Auto / E-rickshaw";

  const realIndex = buildIndex(input.rides, { now });
  const useDemo = demoMode(env, realIndex.rides);
  const rides = useDemo ? [...(input.rides || []), ...demoRides(ZONES, { now })] : input.rides || [];
  const index = useDemo ? buildIndex(rides, { now }) : realIndex;
  let open = input.open || [];
  let demoOpen = false;
  if (useDemo && !open.some(ride => ride.status === "searching")) {
    const demand = expectedDemand(index, query);
    const busyZones = [...demand.entries()]
      .sort((a, b) => (b[1].history + b[1].context) - (a[1].history + a[1].context))
      .map(([id]) => id);
    open = demoOpenRequests(ZONES, { now, busyZones });
    demoOpen = true;
  }

  const retrieved = retrieve(index, query);
  const candidates = rankHotspots(index, { query, driver: { ...driver, vehicle }, open, drivers: input.drivers || [], limit: 5 });
  const pools = vehicle === "Bike" ? [] : findPools(open, { now });
  const corridors = poolCorridors(index, query);
  const driverZone = assignZone(driver.lat, driver.lng);

  const ai = await analyze(
    { query, vehicle, lang, driverArea: driverZone ? ZONES[driverZone].name : null, retrieved, hotspots: candidates, pools, corridors },
    { env, fetchImpl: deps.fetchImpl, now: now.getTime() }
  );

  let hotspots = candidates.slice(0, 3);
  if (ai.used) {
    const byId = new Map(candidates.map(h => [h.zone.id, h]));
    hotspots = ai.order.slice(0, 3).map(o => ({ ...byId.get(o.id), aiReason: o.reason }));
  }
  const strip = pool => {
    const { rideIds, ...rest } = pool;
    return input.includeRideIds ? pool : rest;
  };
  return {
    generatedAt: now.toISOString(),
    nepalTime: { hour: Math.floor(query.hour), dayType: query.dayType },
    vehicle,
    data: {
      realRides: realIndex.rides,
      demo: useDemo,
      demoOpenRequests: demoOpen,
      note: useDemo ? "Sample Biratnagar trips are mixed in because GoRide has little ride history yet. They are not real requests." : null
    },
    hotspots,
    pooling: {
      available: vehicle !== "Bike",
      live: pools.map(strip),
      corridors,
      tip: ai.used && ai.poolingTip ? ai.poolingTip : rulePoolingTip(vehicle, pools, corridors)
    },
    analysis: {
      by: ai.used ? "gemini" : "rules",
      model: ai.used ? ai.model : null,
      cached: ai.cached,
      ms: ai.ms,
      fallbackReason: ai.used ? null : ai.error,
      summary: ai.used ? ai.summary : ruleSummary(hotspots, query)
    },
    retrieved: retrieved.map(({ doc, sim }) => ({ id: doc.id, kind: doc.kind, relevance: round(sim, 2), text: doc.text }))
  };
}

function ruleSummary(hotspots, query) {
  if (!hotspots.length) return "Not enough ride activity at this hour to suggest an area. Stay online near a main chowk.";
  const best = hotspots[0];
  return `Head toward ${best.zone.name}: about ${best.expectedRidesNextHour} rides expected in the next hour on ${query.dayType === "saturday" ? "a Saturday" : "a weekday"}, ` +
    (best.nearbyDrivers ? `with ${best.nearbyDrivers} other ${best.nearbyDrivers === 1 ? "driver" : "drivers"} nearby.` : "and no other GoRide driver nearby.");
}

function rulePoolingTip(vehicle, pools, corridors) {
  if (vehicle === "Bike") return "Pooling is for autos and cars; a bike carries one passenger.";
  if (pools.length) {
    const p = pools[0];
    return `${p.size} waiting riders at ${p.pickupArea} are going the same way (${p.dropAreas.join(", ")}). One trip saves about ${p.savedKm} km.`;
  }
  if (corridors.length) return `${corridors[0].from} to ${corridors[0].to} is busy now: offer shared seats on that route.`;
  return null;
}

module.exports = {
  ZONES, ZONE_LIST, POOL, MIN_REAL_RIDES,
  assignZone, nepalTime, buildIndex, similarity, retrieve, expectedDemand, rankHotspots,
  poolRoute, findPools, poolCorridors, buildPrompt, analyze, clearCache, demoMode, suggest, vehicleKey
};
