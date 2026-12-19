/* Pickup-point assistant: place aliases + geographic matching.
 * Pure functions so the same logic serves the API, tests and the browser. */

const EARTH_KM = 6371;

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function distanceKm(a, b) {
  if (!a || !b) return null;
  const toRad = deg => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h))) * 100) / 100;
}

/** Build a searchable index from place_aliases rows (or the static seed list). */
function createPlaceIndex(rows) {
  const places = new Map();
  for (const row of rows || []) {
    const name = row.place_name || row.name;
    if (!name) continue;
    const key = normalize(name);
    if (!places.has(key)) {
      places.set(key, {
        name,
        area: row.area || name,
        lat: Number(row.lat),
        lng: Number(row.lng),
        kind: row.kind || "area",
        aliases: new Set([key]),
        // Knowledge-base entries (every OpenStreetMap name) only match when the text is exactly their name,
        // so vague text is still rejected instead of landing on a random shop.
        exactOnly: Boolean(row.exactOnly)
      });
    } else if (!row.exactOnly) {
      places.get(key).exactOnly = false;
    }
    places.get(key).aliases.add(normalize(row.alias || name));
  }
  return { list: Array.from(places.values()) };
}

/**
 * Resolve free text to a known place.
 * exact alias > prefix match > token overlap; returns null when nothing is close.
 */
function resolve(text, index) {
  const query = normalize(text);
  if (!query) return null;
  let best = null;
  for (const place of index.list) {
    if (place.exactOnly) {
      if (place.aliases.has(query) && (best?.confidence || 0) < 1) best = { place, confidence: 1, matchedAlias: query };
      continue;
    }
    for (const alias of place.aliases) {
      let score = 0;
      if (alias === query) score = 1;
      else if (query.startsWith(alias) || alias.startsWith(query)) score = 0.82;
      else {
        const aliasTokens = new Set(alias.split(" "));
        const queryTokens = query.split(" ").filter(Boolean);
        const hits = queryTokens.filter(token => aliasTokens.has(token)).length;
        if (hits) score = 0.4 + (0.4 * hits) / Math.max(aliasTokens.size, queryTokens.length);
      }
      if (score > (best?.confidence || 0)) {
        best = { place, confidence: Math.round(score * 100) / 100, matchedAlias: alias };
      }
    }
  }
  return best && best.confidence >= 0.4 ? best : null;
}

/** Resolve pickup and destination, and reject a route whose ends are the same stop. */
function resolveTrip(pickupText, destinationText, index) {
  const pickup = resolve(pickupText, index);
  const destination = resolve(destinationText, index);
  const problems = [];
  if (!pickup) problems.push({ field: "pickup", message: "Pickup location not recognised." });
  if (!destination) problems.push({ field: "destination", message: "Destination not recognised." });
  if (pickup && destination && pickup.place.name === destination.place.name) {
    problems.push({ field: "destination", message: "Pickup and destination are the same place." });
  }
  const distance = pickup && destination ? distanceKm(pickup.place, destination.place) : null;
  return { pickup, destination, distanceKm: distance, problems };
}

/** Suggestion list for the "where from / where to" inputs. */
function suggest(text, index, limit = 5) {
  const query = normalize(text);
  return index.list
    .filter(place => !place.exactOnly)
    .map(place => {
      const aliases = Array.from(place.aliases);
      const score = query
        ? Math.max(...aliases.map(alias =>
            alias === query ? 1 : alias.startsWith(query) || query.startsWith(alias) ? 0.8 : alias.includes(query) ? 0.5 : 0))
        : 0.5;
      return { name: place.name, area: place.area, kind: place.kind, lat: place.lat, lng: place.lng, score };
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Nearest known stop to raw coordinates (driver-side pickup snapping). */
function nearest(lat, lng, index, limit = 3) {
  return index.list
    .filter(place => !place.exactOnly)
    .map(place => ({ name: place.name, area: place.area, distanceKm: distanceKm({ lat, lng }, place) }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);
}

module.exports = { EARTH_KM, normalize, distanceKm, createPlaceIndex, resolve, resolveTrip, suggest, nearest };
