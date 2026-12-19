/* Subscription plan periods and readable subscription state (no payment gateway). */

const PLAN_DURATIONS = {
  daily: "1 day",
  weekly: "7 days",
  monthly: "1 month",
  yearly: "1 year"
};

/** "bike_weekly" -> "7 days"; the free demo plan and unknown plans return null. */
function planDuration(plan) {
  const value = String(plan || "").toLowerCase();
  if (!value || value === "demo_free") return null;
  const suffix = value.split("_").filter(Boolean).pop();
  return PLAN_DURATIONS[suffix] || null;
}

/**
 * Resolve the stored subscription fields into the state the API reports.
 * An expired period is never reported as active, even if the row still says so.
 */
function subscriptionState(row, now = new Date()) {
  const plan = row?.subscription_plan || "demo_free";
  const stored = row?.subscription_status || "inactive";
  const startedAt = row?.subscription_started_at || null;
  const expiresAt = row?.subscription_expires_at || null;
  const expired = Boolean(expiresAt && new Date(expiresAt) <= now);
  let status = stored;
  if (expired && stored === "active") status = "expired";
  return {
    plan,
    status,
    active: status === "active" && !expired,
    startedAt: startedAt ? new Date(startedAt).toISOString() : null,
    expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    expires: status === "expired"
  };
}

module.exports = { PLAN_DURATIONS, planDuration, subscriptionState };
