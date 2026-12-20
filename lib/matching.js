/* GoRide Instant Neighbour Dispatch (IND).
 * Scores eligible nearby drivers using arrival time on real roads (when the
 * dispatcher passes road times from lib/road-eta.js; straight-line estimate
 * otherwise), the direction the driver is heading, observed offer acceptance,
 * confidence-adjusted ratings, trip reliability and pickup proximity.
 * Scores rank candidates; the dispatch layer broadcasts to a small batch.
 */
const { bearingDeg } = require("./road-eta");

const WEIGHTS = Object.freeze({ eta: 0.40, acceptance: 0.20, heading: 0.10, rating: 0.15, reliability: 0.10, proximity: 0.05 });
// Within this distance the pickup is "here", whatever the heading.
const HEADING_NEAR_KM = 0.15;
const MAX_CANDIDATE_KM = 12;
const RATING_PRIOR = 4.2;
const RATING_PRIOR_COUNT = 5;
const ACCEPTANCE_PRIOR = 0.65;
const ACCEPTANCE_PRIOR_COUNT = 5;
const MAX_ETA_MINUTES = 30;

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Number(value) : min));
}
function round(value, places = 3) { const scale = 10 ** places; return Math.round(value * scale) / scale; }

function haversine(lat1, lng1, lat2, lng2) {
  const v = [lat1, lng1, lat2, lng2].map(Number);
  if (v.some(x => !Number.isFinite(x)) || Math.abs(v[0]) > 90 || Math.abs(v[2]) > 90 || Math.abs(v[1]) > 180 || Math.abs(v[3]) > 180) return null;
  const rad = d => d * Math.PI / 180;
  const dLat = rad(v[2] - v[0]), dLng = rad(v[3] - v[1]);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(v[0])) * Math.cos(rad(v[2])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

function bayesianRatingScore(average, count, prior = RATING_PRIOR, priorCount = RATING_PRIOR_COUNT) {
  const n = Math.max(0, Number(count) || 0);
  const r = clamp(Number(average) || prior, 1, 5);
  const adjusted = (priorCount * prior + n * r) / (priorCount + n);
  return { adjustedRating: round(adjusted, 2), score: clamp((adjusted - 1) / 4) };
}

function bayesianAcceptanceScore(accepted, responses, prior = ACCEPTANCE_PRIOR, priorCount = ACCEPTANCE_PRIOR_COUNT) {
  const n = Math.max(0, Number(responses) || 0);
  const wins = clamp(Number(accepted) || 0, 0, n);
  return clamp((priorCount * prior + wins) / (priorCount + n));
}

/** 1 when the driver is moving straight toward the pickup, 0 when straight away; 0.5 when unknown. */
function headingScore(driver, pickup, km) {
  const heading = driver.headingDeg == null ? NaN : Number(driver.headingDeg);
  if (!Number.isFinite(heading)) return 0.5;
  if (Number.isFinite(km) && km <= HEADING_NEAR_KM) return 1;
  const toPickup = bearingDeg({ lat: driver.lat, lng: driver.lng }, pickup);
  const diff = Math.abs(((heading - toPickup + 540) % 360) - 180);
  return clamp((1 + Math.cos(diff * Math.PI / 180)) / 2);
}

function estimateEtaMinutes(distanceKm, vehicle) {
  const type = String(vehicle || "").toLowerCase();
  const speedKmh = type.includes("car") ? 24 : type.includes("bike") ? 22 : 18;
  return Math.max(1, Math.ceil(distanceKm / speedKmh * 60 + 1));
}

/**
 * roadTimes: optional Map(phone -> { minutes, km }) of driver-to-pickup times on
 * real roads. A driver with a road time is ranked by it; others by straight line.
 */
function rankCandidates(ride, drivers, { maxDistanceKm = MAX_CANDIDATE_KM, roadTimes = null } = {}) {
  const pickupLat = Number(ride?.pickupLat), pickupLng = Number(ride?.pickupLng);
  if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng)) return [];
  const requestedVehicle = String(ride?.vehicle || "").toLowerCase();
  const ranked = [];
  for (const driver of drivers || []) {
    if (!driver.approved || !driver.online || Number(driver.activeRides || 0) > 0) continue;
    if (!Number.isFinite(Number(driver.lat)) || !Number.isFinite(Number(driver.lng))) continue;
    const lastSeenMin = Math.max(0, Number(driver.lastSeenMin) || 0);
    if (lastSeenMin > 2) continue;
    const km = haversine(pickupLat, pickupLng, driver.lat, driver.lng);
    if (km == null || km > maxDistanceKm) continue;
    const vehicle = String(driver.vehicle || "").toLowerCase();
    if (requestedVehicle && vehicle && !vehicle.includes(requestedVehicle.split(" ")[0])) continue;
    if (ride.requestedFemaleDriver && driver.female !== true) continue;

    const road = roadTimes && typeof roadTimes.get === "function" ? roadTimes.get(driver.phone) : null;
    const etaMinutes = road && Number.isFinite(road.minutes) ? road.minutes : estimateEtaMinutes(km, ride.vehicle);
    const etaSource = road && Number.isFinite(road.minutes) ? "road" : "straight_line";
    const etaScore = Math.exp(-etaMinutes / MAX_ETA_MINUTES);
    const directionScore = headingScore(driver, { lat: pickupLat, lng: pickupLng }, km);
    const rating = bayesianRatingScore(driver.rating, driver.ratingCount);
    const completed = Math.max(0, Number(driver.completedTrips) || 0);
    const assigned = Math.max(completed, Number(driver.assignedTrips) || completed);
    const reliabilityScore = assigned > 0 ? clamp(completed / assigned) : 0.75;
    const acceptanceScore = bayesianAcceptanceScore(driver.acceptedOffers, driver.respondedOffers);
    const proximityScore = Math.exp(-km / maxDistanceKm);
    const score = WEIGHTS.eta * etaScore
      + WEIGHTS.acceptance * acceptanceScore
      + WEIGHTS.heading * directionScore
      + WEIGHTS.rating * rating.score
      + WEIGHTS.reliability * reliabilityScore
      + WEIGHTS.proximity * proximityScore;
    ranked.push({
      phone: driver.phone, name: driver.name, distanceKm: round(km, 2), etaMinutes, etaSource,
      roadKm: road && Number.isFinite(road.km) ? road.km : null,
      score: round(score), adjustedRating: rating.adjustedRating,
      acceptanceProbability: round(acceptanceScore),
      breakdown: { eta: round(etaScore), acceptance: round(acceptanceScore), heading: round(directionScore), rating: round(rating.score), reliability: round(reliabilityScore), proximity: round(proximityScore) }
    });
  }
  return ranked.sort((a, b) => b.score - a.score || a.etaMinutes - b.etaMinutes || a.distanceKm - b.distanceKm);
}

// Only widen an empty band. Keep the score order and all eligibility filters.
function dispatchBand(ranked, startKm) {
  let radiusKm = Math.min(MAX_CANDIDATE_KM, startKm);
  while (radiusKm < MAX_CANDIDATE_KM && !ranked.some(driver => driver.distanceKm <= radiusKm)) {
    radiusKm = Math.min(MAX_CANDIDATE_KM, radiusKm + 4);
  }
  return { radiusKm, candidates: ranked.filter(driver => driver.distanceKm <= radiusKm) };
}

module.exports = {
  dispatchBand,
  WEIGHTS, MAX_CANDIDATE_KM, RATING_PRIOR, RATING_PRIOR_COUNT,
  ACCEPTANCE_PRIOR, ACCEPTANCE_PRIOR_COUNT,
  haversine, bayesianRatingScore, bayesianAcceptanceScore, estimateEtaMinutes, headingScore, rankCandidates
};
