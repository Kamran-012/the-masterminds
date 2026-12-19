/* Demand forecasting: hourly buckets per area, moving average plus linear trend. */

const DEFAULT_HORIZON = 3;

/** Bucket ride rows into local hour slots per area. */
function bucketRides(rows, { hours = 24 } = {}) {
  const buckets = new Map();
  for (const row of rows || []) {
    const at = new Date(row.created_at || row.createdAt || Date.now());
    if (Number.isNaN(at.getTime())) continue;
    const area = String(row.area || row.pickup_area || "unknown").toLowerCase();
    const hour = new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 13);
    const key = `${area}|${hour}`;
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  return Array.from(buckets, ([key, count]) => {
    const [area, hour] = key.split("|");
    return { area, hour, rides: count };
  }).sort((a, b) => a.hour.localeCompare(b.hour)).slice(-hours * 7);
}

/**
 * Forecast the next `horizon` hours per area: last value + average hourly trend,
 * blended with a 3-point moving average so a single spike cannot dominate.
 */
function forecastDemand(buckets, { horizon = DEFAULT_HORIZON } = {}) {
  const byArea = new Map();
  for (const bucket of buckets || []) {
    if (!byArea.has(bucket.area)) byArea.set(bucket.area, []);
    byArea.get(bucket.area).push(bucket);
  }

  const areas = [];
  for (const [area, series] of byArea) {
    const sorted = series.slice().sort((a, b) => a.hour.localeCompare(b.hour));
    const values = sorted.map(item => Number(item.rides) || 0);
    if (!values.length) continue;
    const recent = values.slice(-6);
    const movingAverage = recent.reduce((sum, value) => sum + value, 0) / recent.length;
    const trend = linearTrend(values);
    const lastHour = sorted[sorted.length - 1].hour;
    const forecast = [];
    for (let step = 1; step <= horizon; step += 1) {
      const base = Math.max(0, movingAverage + trend * (recent.length / 2 + step));
      forecast.push({ hour: shiftHour(lastHour, step), expectedRides: Math.round(base * 10) / 10 });
    }
    const totalObserved = values.reduce((sum, value) => sum + value, 0);
    areas.push({
      area,
      observed: totalObserved,
      averagePerHour: Math.round(movingAverage * 10) / 10,
      trend: Math.round(trend * 100) / 100,
      direction: trend > 0.15 ? "rising" : trend < -0.15 ? "falling" : "steady",
      forecast
    });
  }

  areas.sort((a, b) => b.averagePerHour - a.averagePerHour);
  return {
    areas,
    peak: areas[0] ? { area: areas[0].area, expectedRides: areas[0].forecast[0]?.expectedRides || 0 } : null,
    horizon
  };
}

/** Slope of the least-squares line through the series. */
function linearTrend(values) {
  const n = values.length;
  if (n < 2) return 0;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / n;
  let numerator = 0;
  let denominator = 0;
  values.forEach((value, index) => {
    numerator += (index - meanX) * (value - meanY);
    denominator += (index - meanX) ** 2;
  });
  return denominator === 0 ? 0 : numerator / denominator;
}

function shiftHour(hour, steps) {
  const date = new Date(hour + ":00Z");
  date.setUTCHours(date.getUTCHours() + steps);
  return date.toISOString().slice(0, 13);
}

module.exports = { DEFAULT_HORIZON, bucketRides, forecastDemand, linearTrend };
