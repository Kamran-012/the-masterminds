"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");

// Server-to-server voice webhooks must reach their own secret check without a browser
// Origin header or a signed-in user. The database is mocked; every request below is
// rejected by the route's own secret check before any query runs.
async function server(t) {
  const before = process.env;
  process.env = {
    ...before, NODE_ENV: "production", VERCEL: "1", SMS_PROVIDER: "disabled",
    DATABASE_URL: "postgresql://127.0.0.1:1/unused", DATABASE_URL_UNPOOLED: "",
    VOICE_BOOKING_WEBHOOK_SECRET: "voice-secret-for-tests-at-least-32-characters",
    VOIPBIN_WEBHOOK_SECRET: "voipbin-secret-for-tests-at-least-32-chars"
  };
  t.after(() => {
    process.env = before;
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../db")];
  });
  t.mock.method(require("../db"), "init", async () => ({}));
  const srv = http.createServer(require("../server"));
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const base = "http://127.0.0.1:" + srv.address().port;
  return { call: (path, options) => fetch(base + path, options) };
}

const post = (body, headers = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body)
});

test("voice webhooks are not blocked by the browser origin check or sign-in requirement", async t => {
  const { call } = await server(t);
  const cases = [
    ["/api/voice/voipbin/otp/start", post({ secret: "wrong-secret", callId: "call-1" }), /VoIPBin webhook is not authorised/],
    ["/api/voice/voipbin/otp/booking", post({ secret: "wrong-secret", callId: "call-1" }), /VoIPBin webhook is not authorised/],
    ["/api/voice/turn", post({}, { Authorization: "Bearer wrong-secret" }), /Voice assistant is not authorised/],
    ["/api/voice/bookings", post({}, { Authorization: "Bearer wrong-secret" }), /Voice booking service is not authorised/]
  ];
  for (const [path, options, expected] of cases) {
    const res = await call(path, options);
    const body = await res.json();
    assert.equal(res.status, 401, path);
    assert.match(body.error, expected, path);
  }
});

test("browser writes without an origin are still rejected", async t => {
  const { call } = await server(t);
  const res = await call("/api/admin/login", post({}));
  const body = await res.json();
  assert.equal(res.status, 403);
  assert.match(body.error, /Cross-site request rejected/);
});
