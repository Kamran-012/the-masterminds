const test = require("node:test");
const assert = require("node:assert/strict");
const passes = require("../public/driver-pass");

const now = new Date("2026-12-20T06:00:00Z");
const later = iso => new Date(now.getTime() + iso * 3600 * 1000).toISOString();

test("bikes and autos start at NPR 40 a day; cars at NPR 100", () => {
  assert.equal(passes.findPlan("Bike", "daily").price, 40);
  assert.equal(passes.findPlan("Auto / E-rickshaw", "daily").price, 40);
  assert.equal(passes.findPlan("Car", "daily").price, 100);
  for (const plans of Object.values(passes.catalog)) {
    assert.deepEqual(plans.map(p => p.value), ["daily", "weekly", "monthly"]);
    // Longer passes cost less per day.
    assert.ok(plans[1].price / 7 < plans[0].price && plans[2].price / 30 < plans[1].price / 7);
  }
});

test("only a bought, unexpired pass is active", () => {
  const row = { vehicle: "Bike", subscription_plan: "weekly", subscription_status: "active", subscription_expires_at: later(5) };
  assert.equal(passes.passState(row, now).active, true);
  assert.equal(passes.passState({ ...row, subscription_expires_at: later(-1) }, now).active, false);
  assert.equal(passes.passState({ ...row, subscription_status: "inactive" }, now).active, false);
  assert.equal(passes.passState({ ...row, subscription_plan: "demo_free" }, now).active, false);
  assert.equal(passes.passState({ ...row, subscription_expires_at: null }, now).active, false);
  assert.equal(passes.passState(undefined, now).active, false);
  assert.equal(passes.passState({ ...row, subscription_plan: "bike_weekly" }, now).label, "Week pass");
});

test("buying while a pass is active adds to its end", () => {
  const day = passes.findPlan("Bike", "daily");
  const fresh = passes.passPeriod(day, { active: false }, now);
  assert.equal(fresh.expiresAt.toISOString(), later(24));
  const stacked = passes.passPeriod(day, { active: true, expiresAt: later(5) }, now);
  assert.equal(stacked.expiresAt.toISOString(), later(29));
  assert.ok(stacked.expiresAt > stacked.startedAt);
});

test("unknown plans are refused", () => {
  assert.equal(passes.findPlan("Bike", "yearly"), null);
  assert.equal(passes.findPlan("Bike", "gold"), null);
  assert.equal(passes.findPlan("Bike", ""), null);
});
