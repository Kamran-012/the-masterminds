/* Safety monitoring: GPS rules over an active ride. Pure rules, no ML service. */

const RULES = {
  maxSpeedKmh: 90,
  maxStopMin: 10,
  maxDeviationKm: 3,
  maxJumpKmPerMin: 5,
  stalePingMin: 5
};

/** Distance from a point to the pickup→destination segment, in km. */
function pointToSegmentKm(point, start, end) {
  if (!point || !start || !end) return null;
  const toRad = deg => (Number(deg) * Math.PI) / 180;
  const project = (lat, lng) => ({ x: toRad(lng) * Math.cos(toRad(start.lat)), y: toRad(lat) });
  const p = project(point.lat, point.lng);
  const a = project(start.lat, start.lng);
  const b = project(end.lat, end.lng);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  const closest = { x: a.x + t * dx, y: a.y + t * dy };
  const km = Math.sqrt((p.x - closest.x) ** 2 + (p.y - closest.y) ** 2) * 6371;
  return Math.round(km * 100) / 100;
}

function haversineKm(a, b) {
  if (!a || !b) return null;
  const toRad = deg => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h))) * 100) / 100;
}

/**
 * @param trip { status, pickup: {lat,lng}, destination: {lat,lng}, startedAt }
 * @param pings [{ lat, lng, speedKmh, at }] ordered oldest → newest
 */
function detectAnomalies(trip, pings = [], now = new Date()) {
  const events = [];
  const add = (kind, severity, detail) => events.push({ kind, severity, detail });
  const ordered = pings.slice().sort((a, b) => new Date(a.at) - new Date(b.at));

  if (!ordered.length) {
    add("no_location_signals", "medium", { message: "Driver shared no location during the trip." });
    return events;
  }

  const last = ordered[ordered.length - 1];
  const lastAt = new Date(last.at);
  const minutesSincePing = (now.getTime() - lastAt.getTime()) / 60000;
  const active = ["accepted", "arrived", "in_progress"].includes(String(trip?.status));
  if (active && minutesSincePing > RULES.stalePingMin) {
    add("location_stale", "medium", {
      minutesSincePing: Math.round(minutesSincePing),
      limitMinutes: RULES.stalePingMin
    });
  }

  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    const gapMin = Math.max(0.0167, (new Date(current.at) - new Date(previous.at)) / 60000);
    const jumpKm = haversineKm(previous, current);
    if (jumpKm != null && jumpKm / gapMin > RULES.maxJumpKmPerMin) {
      add("location_jump", "high", { km: jumpKm, minutes: Math.round(gapMin * 10) / 10 });
    }
  }

  const speeding = ordered.filter(ping => Number(ping.speedKmh) > RULES.maxSpeedKmh);
  if (speeding.length) {
    add("overspeed", "high", {
      maxSpeedKmh: Math.max(...speeding.map(ping => Number(ping.speedKmh))),
      limitKmh: RULES.maxSpeedKmh,
      readings: speeding.length
    });
  }

  if (trip?.pickup && trip?.destination && String(trip.status) === "in_progress") {
    const worst = ordered
      .map(ping => ({ ping, km: pointToSegmentKm(ping, trip.pickup, trip.destination) }))
      .filter(item => item.km != null)
      .sort((a, b) => b.km - a.km)[0];
    if (worst && worst.km > RULES.maxDeviationKm) {
      add("route_deviation", "high", { offRouteKm: worst.km, limitKm: RULES.maxDeviationKm });
    }
  }

  const stop = longestStop(ordered);
  if (String(trip?.status) === "in_progress" && stop.minutes > RULES.maxStopMin) {
    add("long_stop", "medium", { minutes: Math.round(stop.minutes), limitMinutes: RULES.maxStopMin });
  }

  return events;
}

/** Longest stretch where the vehicle moved less than 150 m between pings. */
function longestStop(pings) {
  let best = { minutes: 0, from: null };
  let start = null;
  for (let index = 1; index < pings.length; index += 1) {
    const moved = haversineKm(pings[index - 1], pings[index]) || 0;
    if (moved < 0.15) {
      start = start || new Date(pings[index - 1].at);
      const minutes = (new Date(pings[index].at) - start) / 60000;
      if (minutes > best.minutes) best = { minutes, from: start.toISOString() };
    } else {
      start = null;
    }
  }
  return best;
}

module.exports = { RULES, pointToSegmentKm, haversineKm, detectAnomalies, longestStop };
