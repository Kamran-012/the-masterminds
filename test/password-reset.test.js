"use strict";
// Forgot password (lib/neon-auth.js): same answer for every email, the reset link always points back
// to this site, the client can't pick where it goes, and requests are rate limited. No real email is sent:
// Neon Auth is replaced by a fake fetch.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");

const ORIGIN = "https://the-masterminds.vercel.app";
const BASE = "https://auth.example.test/neondb/auth";

async function setup(t, { upstream = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }), options = {} } = {}) {
  const before = { ...process.env };
  Object.assign(process.env, { NEON_AUTH_BASE_URL: BASE, NEON_AUTH_COOKIE_SECRET: "s".repeat(40), GORIDE_PUBLIC_ORIGIN: ORIGIN, NODE_ENV: "test" });
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const body = init.body ?? (input instanceof Request ? await input.clone().text() : undefined);
    calls.push({ url: String(url), body: typeof body === "string" ? body : body ? Buffer.from(await new Response(body).arrayBuffer()).toString() : "" });
    return upstream(String(url));
  };
  t.after(() => { globalThis.fetch = realFetch; process.env = before; });
  const { handleAuthRoute } = require("../lib/neon-auth");
  const srv = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://x").pathname;
    if (!(await handleAuthRoute(req, res, pathname, options))) { res.writeHead(404); res.end(); }
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(r => srv.close(r)));
  const port = srv.address().port;
  const post = (path, body) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port, path, method: "POST",
      headers: { host: "the-masterminds.vercel.app", "content-type": "application/json", "content-length": Buffer.byteLength(data), origin: ORIGIN } }, res => {
      let text = ""; res.on("data", c => { text += c; }); res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(text || "{}") }));
    });
    req.on("error", reject); req.end(data);
  });
  return { post, calls };
}

const upstreamBody = call => JSON.parse(call.body || "{}");

test("a reset request answers the same for known and unknown emails", async t => {
  let known = true;
  const { post, calls } = await setup(t, { upstream: () => known
    ? new Response(JSON.stringify({ status: true }), { status: 200, headers: { "content-type": "application/json" } })
    : new Response(JSON.stringify({ code: "USER_NOT_FOUND", message: "User not found" }), { status: 400, headers: { "content-type": "application/json" } }) });
  const a = await post("/api/auth/neon/request-password-reset", { email: "rider@example.com" });
  known = false;
  const b = await post("/api/auth/neon/request-password-reset", { email: "nobody@example.com" });
  assert.equal(a.status, 200);
  assert.deepEqual(a, b);
  assert.match(a.json.message, /If that email has an account/);
  assert.equal(calls.length, 2);
});

test("the reset link always comes back to this site's reset page", async t => {
  const { post, calls } = await setup(t);
  await post("/api/auth/neon/request-password-reset", { email: "Rider@Example.com", redirectTo: "https://evil.example/steal" });
  await post("/api/auth/neon/forget-password", { email: "rider@example.com", redirectTo: "https://evil.example/steal" });
  for (const call of calls) {
    assert.ok(call.url.startsWith(BASE + "/request-password-reset"), call.url);
    assert.deepEqual(upstreamBody(call), { email: "rider@example.com", redirectTo: ORIGIN + "/reset-password.html" });
  }
});

test("a bad email is refused, and the per-email limit answers the same and sends nothing", async t => {
  const { post, calls } = await setup(t, { options: { limitEmail: async email => email === "busy@example.com" } });
  assert.equal((await post("/api/auth/neon/request-password-reset", { email: "not-an-email" })).status, 400);
  const limited = await post("/api/auth/neon/request-password-reset", { email: "busy@example.com" });
  assert.equal(limited.status, 200);
  assert.match(limited.json.message, /If that email has an account/);
  assert.equal(calls.length, 0);
});

test("the email-code reset gets the same treatment", async t => {
  const { post, calls } = await setup(t, { upstream: () => new Response("{}", { status: 400 }) });
  const res = await post("/api/auth/neon/email-otp/request-password-reset", { email: "nobody@example.com" });
  assert.equal(res.status, 200);
  assert.match(res.json.message, /sent a code/);
  assert.ok(calls[0].url.endsWith("/email-otp/request-password-reset"));
});

test("setting the new password sends only the token and password, and explains an expired link", async t => {
  const { post, calls } = await setup(t, { upstream: () => new Response(JSON.stringify({ code: "INVALID_TOKEN", message: "invalid token" }), { status: 400, headers: { "content-type": "application/json" } }) });
  assert.equal((await post("/api/auth/neon/reset-password", { token: "abcDEF123_-xyz", newPassword: "short" })).status, 400);
  assert.equal(calls.length, 0);
  const res = await post("/api/auth/neon/reset-password", { token: "abcDEF123_-xyz", newPassword: "a-long-new-password", email: "x@y.z" });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /expired or was already used/);
  assert.deepEqual(upstreamBody(calls[0]), { token: "abcDEF123_-xyz", newPassword: "a-long-new-password" });
});

test("reset requests are limited to 5 per address every 15 minutes", async () => {
  const { retryAfter } = require("../lib/request-policy");
  const counts = new Map();
  const db = { query: async (sql, params) => {
    if (!sql.startsWith("insert")) return { rows: [] };
    const n = (counts.get(params[0]) || 0) + 1; counts.set(params[0], n); return { rows: [{ attempts: n }] };
  } };
  const req = { headers: {}, socket: { remoteAddress: "203.0.113.9" } };
  const results = [];
  for (let i = 0; i < 6; i++) results.push(await retryAfter(db, req, "/api/auth/neon/request-password-reset"));
  assert.deepEqual(results, [0, 0, 0, 0, 0, 900]);
  assert.equal(await retryAfter(db, req, "/api/auth/neon/sign-in/email"), 0);
});
