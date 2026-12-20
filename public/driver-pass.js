// GoRide driver pass: drivers buy a pass to go online and get ride offers, and
// keep the whole fare of every trip. Shared by the driver screen and the server.
//
// Prices: a bike rider doing 10 trips of about 4 km a day takes in roughly
// NPR 700 at GoRide fares. A 10% per-trip commission (the cap in Nepal's draft
// ride-hailing standard, and what inDrive charges) would cost them about NPR 70
// a day; the day pass is NPR 40. Weekly and monthly passes cost less per day.
// No payment gateway is connected yet: buying a pass in the app activates it
// without collecting money (demo).
(() => {
  "use strict";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const catalog = {
    Bike: [
      { value: "daily", label: "Day pass", price: 40, days: 1 },
      { value: "weekly", label: "Week pass", price: 250, days: 7 },
      { value: "monthly", label: "Month pass", price: 900, days: 30 }
    ],
    "Auto / E-rickshaw": [
      { value: "daily", label: "Day pass", price: 40, days: 1 },
      { value: "weekly", label: "Week pass", price: 250, days: 7 },
      { value: "monthly", label: "Month pass", price: 900, days: 30 }
    ],
    Car: [
      { value: "daily", label: "Day pass", price: 100, days: 1 },
      { value: "weekly", label: "Week pass", price: 600, days: 7 },
      { value: "monthly", label: "Month pass", price: 2000, days: 30 }
    ]
  };

  function plansFor(vehicle) {
    return catalog[vehicle] || catalog.Bike;
  }

  function findPlan(vehicle, value) {
    // Older rows store "bike_weekly"; the period is the last part.
    const period = String(value || "").toLowerCase().split("_").filter(Boolean).pop();
    return plansFor(vehicle).find(plan => plan.value === period) || null;
  }

  /** Pass state from the stored driver_applications fields. Only a bought, unexpired pass is active. */
  function passState(row, now = new Date()) {
    const vehicle = row?.vehicle || "Bike";
    const plan = findPlan(vehicle, row?.subscription_plan);
    const expiresAt = row?.subscription_expires_at ? new Date(row.subscription_expires_at) : null;
    const active = Boolean(plan && row?.subscription_status === "active" && expiresAt && expiresAt > now);
    return {
      active,
      plan: plan ? plan.value : null,
      label: plan ? plan.label : null,
      price: plan ? plan.price : null,
      expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt.toISOString() : null
    };
  }

  /** Start and end of a newly bought pass. Buying while a pass is active adds to its end. */
  function passPeriod(plan, current, now = new Date()) {
    const currentEnd = current?.active && current.expiresAt ? new Date(current.expiresAt) : null;
    const start = currentEnd && currentEnd > now ? currentEnd : now;
    return { startedAt: now, expiresAt: new Date(start.getTime() + plan.days * DAY_MS) };
  }

  const driverPass = { catalog, plansFor, findPlan, passState, passPeriod };
  if (typeof module === "object" && module.exports) module.exports = driverPass;
  else window.GoRideDriverPass = driverPass;
})();
