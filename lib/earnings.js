/* Driver earnings coach: SQL-shaped summaries plus a simple projection. */

function dayKey(date) {
  const value = date instanceof Date ? date : new Date(date);
  return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/**
 * @param rides completed rides { fare, driver_earning, commission, completed_at, pickup_area }
 */
function coachEarnings(rides = [], { now = new Date(), days = 7 } = {}) {
  const completed = rides
    .filter(ride => ride && (ride.status === undefined || ride.status === "completed"))
    .map(ride => ({
      at: new Date(ride.completed_at || ride.completedAt || 0),
      earning: Number(ride.driver_earning ?? ride.driverEarning ?? 0),
      fare: Number(ride.fare || 0),
      area: String(ride.pickup_area || ride.pickupArea || "unknown").toLowerCase()
    }))
    .filter(ride => !Number.isNaN(ride.at.getTime()));

  const windowStart = now.getTime() - days * 24 * 60 * 60 * 1000;
  const recent = completed.filter(ride => ride.at.getTime() >= windowStart);

  const byDay = new Map();
  const byHour = new Map();
  const byArea = new Map();
  for (const ride of recent) {
    const day = dayKey(ride.at);
    byDay.set(day, (byDay.get(day) || 0) + ride.earning);
    const hour = ride.at.getHours();
    byHour.set(hour, (byHour.get(hour) || 0) + ride.earning);
    byArea.set(ride.area, (byArea.get(ride.area) || 0) + ride.earning);
  }

  const total = recent.reduce((sum, ride) => sum + ride.earning, 0);
  const activeDays = byDay.size || 1;
  const dailyAverage = total / activeDays;
  const firstHalf = recent.filter(ride => ride.at.getTime() < now.getTime() - (days / 2) * 86400000);
  const secondHalf = recent.filter(ride => ride.at.getTime() >= now.getTime() - (days / 2) * 86400000);
  const growth =
    firstHalf.length && secondHalf.length
      ? (sumEarnings(secondHalf) - sumEarnings(firstHalf)) / Math.max(1, sumEarnings(firstHalf))
      : 0;

  const bestHours = Array.from(byHour, ([hour, earning]) => ({ hour, earning: round(earning) }))
    .sort((a, b) => b.earning - a.earning)
    .slice(0, 3);
  const bestAreas = Array.from(byArea, ([area, earning]) => ({ area, earning: round(earning) }))
    .sort((a, b) => b.earning - a.earning)
    .slice(0, 3);

  const suggestions = [];
  if (!recent.length) suggestions.push("Complete a few trips to unlock personalised coaching.");
  if (bestHours.length) {
    suggestions.push(`Your strongest hours were ${bestHours.map(item => `${String(item.hour).padStart(2, "0")}:00`).join(", ")}. Go online then.`);
  }
  if (growth > 0.15) suggestions.push("Earnings are trending up: keep your current schedule.");
  else if (growth < -0.15) suggestions.push("Earnings are trending down: try the busiest hour above and a different pickup area.");
  if (bestAreas.length > 1) suggestions.push(`Shift towards ${bestAreas[0].area} where trips paid best.`);
  if (dailyAverage > 0 && activeDays < days) suggestions.push(`You were active ${activeDays}/${days} days; one extra day adds about NPR ${Math.round(dailyAverage)}.`);

  return {
    windowDays: days,
    trips: recent.length,
    totalEarning: round(total),
    dailyAverage: round(dailyAverage),
    projectionNextWeek: round(dailyAverage * days * (1 + Math.max(-0.3, Math.min(0.3, growth)))),
    growthRate: round(growth),
    bestHours,
    bestAreas,
    byDay: Array.from(byDay, ([day, earning]) => ({ day, earning: round(earning) })).sort((a, b) => a.day.localeCompare(b.day)),
    suggestions
  };
}

function sumEarnings(rides) {
  return rides.reduce((sum, ride) => sum + ride.earning, 0);
}

function round(value) {
  return Math.round(value * 100) / 100;
}

module.exports = { coachEarnings };
