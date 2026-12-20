"use strict";
/* Driver-to-pickup times on real roads, for ranking drivers (lib/matching.js).
 *
 * Asks an OSRM server (OpenStreetMap routing) for one table: every candidate
 * driver to the pickup, in a single request. The default is the free public OSRM
 * server, which needs no key but is a shared demo service; set ROUTING_URL to
 * your own OSRM server, or ROUTING_DISABLED=true to turn this off. Any failure
 * (timeout, bad answer, no route) returns no road times, and matching falls back
 * to the straight-line estimate. */

const DEFAULT_URL = "https://router.project-osrm.org";
const TIMEOUT_MS = 1500;
const MAX_DRIVERS = 8;
// OSRM's public profile is a car. Bikes slip through traffic; autos are slower.
const VEHICLE_FACTOR = { bike: 0.85, auto: 1.15, car: 1 };
const PICKUP_BUFFER_MIN = 1;

function vehicleFactor(vehicle) {
  const v = String(vehicle || "").toLowerCase();
  if (v.includes("bike")) return VEHICLE_FACTOR.bike;
  if (v.includes("auto") || v.includes("rickshaw")) return VEHICLE_FACTOR.auto;
  return VEHICLE_FACTOR.car;
}

function validPoint(p) {
  return p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) &&
    Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;
}

function coord(p) {
  return `${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}`;
}

/**
 * pickup { lat, lng }, drivers [{ phone, lat, lng }] -> Map(phone -> { minutes, km }).
 * Never throws; an empty Map means "no road times, use the fallback".
 */
async function roadTimes(pickup, drivers, { vehicle, env = process.env, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const out = new Map();
  if (String(env.ROUTING_DISABLED || "").toLowerCase() === "true" || typeof fetchImpl !== "function") return out;
  if (!validPoint(pickup)) return out;
  const list = (drivers || []).filter(d => d && d.phone && validPoint(d)).slice(0, MAX_DRIVERS);
  if (!list.length) return out;
  const base = String(env.ROUTING_URL || DEFAULT_URL).replace(/\/+$/, "");
  if (!/^https:\/\//.test(base)) return out;
  const coords = [pickup, ...list].map(coord).join(";");
  const sources = list.map((_, i) => i + 1).join(";");
  const url = `${base}/table/v1/driving/${coords}?sources=${sources}&destinations=0&annotations=duration,distance`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) return out;
    const body = await response.json();
    if (body?.code !== "Ok" || !Array.isArray(body.durations)) return out;
    const factor = vehicleFactor(vehicle);
    list.forEach((driver, i) => {
      const raw = body.durations[i]?.[0];
      if (raw == null) return; // OSRM gives null when no route was found
      const seconds = Number(raw);
      const metres = Number(body.distances?.[i]?.[0]);
      if (!Number.isFinite(seconds) || seconds < 0) return;
      out.set(driver.phone, {
        minutes: Math.max(1, Math.ceil(seconds / 60 * factor + PICKUP_BUFFER_MIN)),
        km: Number.isFinite(metres) ? Math.round(metres / 10) / 100 : null
      });
    });
    return out;
  } catch {
    return new Map();
  } finally {
    clearTimeout(timer);
  }
}

/** Compass bearing in degrees (0 = north, 90 = east) from a to b. */
function bearingDeg(a, b) {
  const rad = d => d * Math.PI / 180;
  const lat1 = rad(Number(a.lat)), lat2 = rad(Number(b.lat));
  const dLng = rad(Number(b.lng) - Number(a.lng));
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

module.exports = { roadTimes, bearingDeg, vehicleFactor, DEFAULT_URL, MAX_DRIVERS, TIMEOUT_MS };
