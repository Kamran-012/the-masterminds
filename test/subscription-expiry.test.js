const test = require("node:test");
const assert = require("node:assert/strict");
const { planDuration, subscriptionState } = require("../lib/subscriptions");

test("subscription plans map to their billing period", () => {
  assert.equal(planDuration("bike_daily"), "1 day");
  assert.equal(planDuration("bike_weekly"), "7 days");
  assert.equal(planDuration("car_monthly"), "1 month");
  assert.equal(planDuration("car_yearly"), "1 year");
  assert.equal(planDuration("demo_free"), null);
  assert.equal(planDuration(""), null);
});

test("an expired subscription is never reported as active", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const state = subscriptionState(
    {
      subscription_plan: "bike_monthly",
      subscription_status: "active",
      subscription_started_at: "2026-10-01T00:00:00Z",
      subscription_expires_at: "2026-11-01T00:00:00Z"
    },
    now
  );
  assert.equal(state.active, false);
  assert.equal(state.status, "expired");
  assert.equal(state.expires, true);
  assert.equal(state.expiresAt, "2026-11-01T00:00:00.000Z");
});

test("a running subscription period is reported as active", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const state = subscriptionState(
    {
      subscription_plan: "car_yearly",
      subscription_status: "active",
      subscription_started_at: "2026-12-01T00:00:00Z",
      subscription_expires_at: "2027-12-01T00:00:00Z"
    },
    now
  );
  assert.equal(state.active, true);
  assert.equal(state.status, "active");
  assert.equal(state.expires, false);
});

test("the free demo plan stays active without an expiry date", () => {
  const state = subscriptionState({
    subscription_plan: "demo_free",
    subscription_status: "active",
    subscription_started_at: "2026-12-01T00:00:00Z",
    subscription_expires_at: null
  });
  assert.equal(state.active, true);
  assert.equal(state.expiresAt, null);
  assert.equal(state.expires, false);
});

test("an inactive subscription is reported inactive even with a future expiry", () => {
  const state = subscriptionState({
    subscription_plan: "bike_daily",
    subscription_status: "inactive",
    subscription_started_at: "2026-12-01T00:00:00Z",
    subscription_expires_at: "2027-01-01T00:00:00Z"
  });
  assert.equal(state.active, false);
  assert.equal(state.status, "inactive");
});
