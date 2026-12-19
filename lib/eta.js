/* ETA prediction: a small linear model per vehicle, fitted from completed rides
 * by least squares and clamped to sane speeds. No external service. */

// Starting speeds (km/h) for a city like Biratnagar; the fit replaces them once
// enough completed trips exist.
const DEFAULT_SPEEDS = { bike: 24, "auto / e-rickshaw": 20, auto: 20, car: 28 };
const PICKUP_BUFFER_MIN = 2;
const MIN_SPEED = 8;
const MAX_SPEED = 70;

function vehicleKey(vehicle) {
  const value = String(vehicle || "").toLowerCase().trim();
  if (value.includes("bike")) return "bike";
  if (value.includes("auto") || value.includes("rickshaw")) return "auto / e-rickshaw";
  if (value.includes("car")) return "car";
  return value || "bike";
}

/** Hourly congestion multiplier: commuter peaks at 9-10 and 17-19. */
function congestion(hourOfDay) {
  const hour = Number.isFinite(hourOfDay) ? hourOfDay : new Date().getHours();
  if (hour >= 17 && hour < 20) return 1.35;
  if (hour >= 8 && hour < 11) return 1.25;
  if (hour >= 22 || hour < 6) return 0.85;
  return 1;
}

function speedFor(vehicle, model) {
  const key = vehicleKey(vehicle);
  const fitted = Number(model?.speeds?.[key]);
  const speed = Number.isFinite(fitted) && fitted > 0 ? fitted : DEFAULT_SPEEDS[key] || DEFAULT_SPEEDS.bike;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
}

/** Predict minutes for a trip; confidence drops without a distance estimate. */
function predict({ distanceKm, vehicle, hourOfDay, trafficFactor = 1 }, model = {}) {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
    return { minutes: null, confidence: 0, reason: "distance unknown" };
  }
  const speed = speedFor(vehicle, model);
  const minutes = (distanceKm / speed) * 60 * congestion(hourOfDay) * Math.max(0.5, Math.min(2, trafficFactor));
  const total = Math.max(2, Math.round(minutes + PICKUP_BUFFER_MIN));
  const sampleCount = model?.samples?.[vehicleKey(vehicle)] || 0;
  const confidence = distanceKm > 25 ? 0.35 : sampleCount >= 20 ? 0.85 : sampleCount >= 5 ? 0.7 : 0.55;
  return { minutes: total, confidence, speedKmh: speed };
}

/**
 * Fit speeds from { vehicle, distanceKm, durationMin } samples.
 * Least squares through the origin: speed = sum(km * min) / sum(km^2) * 60.
 */
function fitModel(samples = []) {
  const grouped = new Map();
  for (const sample of samples) {
    const km = Number(sample.distanceKm);
    const minutes = Number(sample.durationMin);
    if (!Number.isFinite(km) || !Number.isFinite(minutes) || km <= 0.2 || minutes <= 0) continue;
    const key = vehicleKey(sample.vehicle);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push({ km, minutes });
  }
  const speeds = {};
  const counts = {};
  for (const [key, rows] of grouped) {
    counts[key] = rows.length;
    if (rows.length < 5) continue;
    const sumKmMin = rows.reduce((sum, row) => sum + row.km * row.minutes, 0);
    const sumKmSq = rows.reduce((sum, row) => sum + row.km * row.km, 0);
    const minutesPerKm = sumKmMin / sumKmSq;
    if (minutesPerKm > 0) speeds[key] = Math.min(MAX_SPEED, Math.max(MIN_SPEED, 60 / minutesPerKm));
  }
  return { speeds, samples: counts, fittedAt: new Date().toISOString() };
}

module.exports = { DEFAULT_SPEEDS, PICKUP_BUFFER_MIN, vehicleKey, congestion, predict, fitModel };
