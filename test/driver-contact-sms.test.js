const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const alerts = require("../lib/booking-alerts");

test("the driver who accepts a phone booking gets the rider's number and the trip by SMS", () => {
  const text = alerts.driverAcceptedText({ id: "R1", voice_passenger_name: "Sita", passenger_phone: "9800000001",
    pickup: "Traffic Chowk", destination: "Koshi Hospital", fare: 120 });
  assert.equal(text, "GoRide: You accepted ride R1. Rider: Sita, call 9800000001. Pickup: Traffic Chowk. Drop-off: Koshi Hospital. Fare NPR 120 cash.");
  assert.match(alerts.driverAcceptedText({ id: "R2", passenger_phone: "9800000002", pickup: "A", destination: "B", fare: 50 }), /Rider: Customer, call 9800000002/);
});

test("the server sends it only after the accept, only for phone bookings, once per ride", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const start = server.indexOf('if (accepted.booking_source === "phone") {');
  const end = server.indexOf("return mapRide(accepted, user);", start);
  assert.ok(start > 0 && end > start);
  const block = server.slice(start, end);
  assert.match(block, /bookingAlerts\.driverAcceptedText\(accepted\)/);
  assert.match(block, /idempotencyKey: "phone-ride-driver-contact:" \+ accepted\.id/);
  assert.match(block, /setting\.smsMode && setting\.smsPhone \? setting\.smsPhone : user\.phone/);
});

test("the admin website shows rider and driver numbers as tap-to-call links", () => {
  const admin = fs.readFileSync(path.join(__dirname, "..", "public", "admin-console.js"), "utf8");
  assert.match(admin, /const tel = \(value, none\) => value \? '<a href="tel:'\+esc\(value\)\+'">'\+esc\(value\)\+'<\/a>' : esc\(none\);/);
  assert.match(admin, /Rider '\+tel\(x\.passenger_phone, "unknown"\)/);
  assert.match(admin, /tel\(x\.passenger_phone, "Rider unknown"\)\+'<small>Driver: '\+tel\(x\.driver_phone, "none yet"\)/);
});
