const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { readSmsModeUpdate } = require("../lib/driver-sms-mode");

const root = path.join(__dirname, "..");
const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
const migration = fs.readFileSync(path.join(root, "db", "migrations", "035_driver_sms_mode.sql"), "utf8");
const indexHtml = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
const appJs = fs.readFileSync(path.join(root, "public", "app.js"), "utf8");

test("turning SMS mode on uses the given number, normalised", () => {
  assert.deepEqual(readSmsModeUpdate({ enabled: true, phone: "+977 981-234-5678" }, { accountPhone: "9800000000" }), { enabled: true, phone: "9812345678" });
});

test("turning SMS mode on with no number keeps the stored one, else the account phone", () => {
  assert.deepEqual(readSmsModeUpdate({ enabled: true }, { accountPhone: "9800000000", storedPhone: "9811111111" }), { enabled: true, phone: "9811111111" });
  assert.deepEqual(readSmsModeUpdate({ enabled: true, phone: "" }, { accountPhone: "9800000000" }), { enabled: true, phone: "9800000000" });
});

test("turning SMS mode off keeps the stored number unless a new one is given", () => {
  assert.deepEqual(readSmsModeUpdate({ enabled: false }, { accountPhone: "9800000000" }), { enabled: false, phone: null });
  assert.deepEqual(readSmsModeUpdate({ enabled: false, phone: "9822222222" }), { enabled: false, phone: "9822222222" });
});

test("SMS mode rejects a missing switch value and bad numbers", () => {
  assert.throws(() => readSmsModeUpdate({}), /on or off/);
  assert.throws(() => readSmsModeUpdate({ enabled: "true" }), /on or off/);
  assert.throws(() => readSmsModeUpdate({ enabled: true, phone: "12345" }), /valid 10-digit/);
  assert.throws(() => readSmsModeUpdate({ enabled: true }, { accountPhone: "not a phone" }), /Add the mobile number/);
});

test("the migration adds SMS mode off by default, with one driver per SMS number", () => {
  assert.match(migration, /add column if not exists sms_mode boolean not null default false/);
  assert.match(migration, /add column if not exists sms_phone text/);
  assert.match(migration, /check \(sms_phone is null or sms_phone ~ '\^9\[0-9\]\{9\}\$'\)/);
  assert.match(migration, /check \(not sms_mode or sms_phone is not null\)/);
  assert.match(migration, /create unique index if not exists driver_status_sms_phone_unique\s+on driver_status \(sms_phone\)\s+where sms_mode/);
});

test("only a driver can save SMS mode, for their own row, with bound values", () => {
  assert.match(server, /route\("POST", "\/api\/driver\/sms-mode", async \(\{ user, body \}\) =>/);
  assert.match(server, /if \(user\.role !== "driver"\) throw new HttpError\(403, "Only drivers can change SMS mode\."\)/);
  assert.match(server, /insert into driver_status \(phone, online, sms_mode, sms_phone, updated_at\) values \(\$1, false, \$2, \$3, now\(\)\)/);
  assert.match(server, /on conflict \(phone\) do update set sms_mode = \$2, sms_phone = coalesce\(\$3, driver_status\.sms_phone\), updated_at = now\(\)/);
  assert.match(server, /\[user\.phone, update\.enabled, update\.phone\]/);
  assert.match(server, /if \(error\.code === "23505"\) throw new HttpError\(409, "Another driver already gets SMS offers on this number\."\)/);
});

test("saving SMS mode never changes whether the driver is online", () => {
  const start = server.indexOf('route("POST", "/api/driver/sms-mode"');
  const end = server.indexOf("route(", start + 10);
  const body = server.slice(start, end);
  assert.ok(!/do update set[^`]*online/.test(body), "the update must not touch online");
  assert.ok(!body.includes("setDriverOffline"));
});

test("the driver state reports the SMS setting and the dashboard shows it", () => {
  assert.match(server, /\.\.\.\(isDriver \? await driverSmsSetting\(user\.phone\) : \{ smsMode: false, smsPhone: null \}\)/);
  assert.match(indexHtml, /id="smsModeToggle" class="toggle" type="button" aria-pressed="false"/);
  assert.match(indexHtml, /id="smsModePhone"/);
  assert.match(appJs, /api\("\/api\/driver\/sms-mode", \{ method: "POST", body: \{ enabled, phone: phone \|\| undefined \} \}\)/);
  // admin.html loads app.js without these controls, so they are guarded.
  assert.match(appJs, /if \(\$\("smsModeToggle"\)\) \{/);
  assert.match(appJs, /if \(\$\("driverSmsMode"\)\) \{/);
});
