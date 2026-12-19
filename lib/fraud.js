/* Fraud detection: transparent rules with weights, scored 0-100. */

const RULES = {
  cancelsPerDay: 4,
  declineRate: 0.6,
  minDeclines: 5,
  zeroFareCompleted: 2,
  ratingBurst: 10,
  fastCompleteMin: 2
};

/**
 * @param activity {
 *   cancels24h, rides24h, declines, assignments, completedZeroFare,
 *   ratingsFromSamePassenger, fastCompletions, phoneChanges, completedRides
 * }
 */
function detectSignals(activity = {}) {
  const signals = [];
  const add = (signal, weight, detail) => signals.push({ signal, weight, detail });

  if (Number(activity.cancels24h || 0) >= RULES.cancelsPerDay) {
    add("cancel_burst", 25, {
      cancels24h: activity.cancels24h,
      rides24h: activity.rides24h || 0,
      limit: RULES.cancelsPerDay
    });
  }

  const assignments = Number(activity.assignments || 0);
  const declines = Number(activity.declines || 0);
  if (assignments >= RULES.minDeclines && declines / assignments >= RULES.declineRate) {
    add("decline_rate", 20, {
      declines,
      assignments,
      rate: Math.round((declines / assignments) * 100) / 100,
      limit: RULES.declineRate
    });
  }

  if (Number(activity.completedZeroFare || 0) > RULES.zeroFareCompleted) {
    add("zero_fare_completions", 20, { count: activity.completedZeroFare });
  }

  if (Number(activity.ratingsFromSamePassenger || 0) > RULES.ratingBurst) {
    add("rating_burst", 15, { count: activity.ratingsFromSamePassenger, limit: RULES.ratingBurst });
  }

  if (Number(activity.fastCompletions || 0) > 0) {
    add("impossible_trip_duration", 15, {
      count: activity.fastCompletions,
      limitMinutes: RULES.fastCompleteMin
    });
  }

  if (Number(activity.phoneChanges || 0) > 1) {
    add("identity_churn", 10, { phoneChanges: activity.phoneChanges });
  }

  const score = Math.min(100, signals.reduce((sum, signal) => sum + signal.weight, 0));
  const level = score >= 60 ? "high" : score >= 30 ? "medium" : score > 0 ? "low" : "none";
  return {
    score,
    level,
    signals,
    reviewRequired: level === "high",
    summary:
      level === "none"
        ? "No fraud signals in the reviewed window."
        : `${signals.length} signal(s): ${signals.map(signal => signal.signal).join(", ")}.`
  };
}

/** Derive the counters the rules need from plain SQL rows. */
function summarizeActivity({ rides = [], declines = 0, assignments = 0, ratings = [], now = new Date() } = {}) {
  const dayAgo = now.getTime() - 24 * 60 * 60 * 1000;
  const recent = rides.filter(ride => new Date(ride.created_at || ride.createdAt || 0).getTime() >= dayAgo);
  const perPassenger = new Map();
  for (const rating of ratings) {
    const key = rating.passenger_phone || rating.passengerPhone;
    if (!key) continue;
    perPassenger.set(key, (perPassenger.get(key) || 0) + 1);
  }
  return {
    cancels24h: recent.filter(ride => ride.status === "cancelled").length,
    rides24h: recent.length,
    declines,
    assignments,
    completedZeroFare: rides.filter(ride => ride.status === "completed" && Number(ride.fare || 0) === 0).length,
    ratingsFromSamePassenger: perPassenger.size ? Math.max(...perPassenger.values()) : 0,
    fastCompletions: rides.filter(ride => {
      if (ride.status !== "completed" || !ride.started_at || !ride.completed_at) return false;
      const minutes = (new Date(ride.completed_at) - new Date(ride.started_at)) / 60000;
      return minutes >= 0 && minutes < RULES.fastCompleteMin;
    }).length,
    phoneChanges: 0
  };
}

module.exports = { RULES, detectSignals, summarizeActivity };
